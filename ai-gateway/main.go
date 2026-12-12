// Eva's trimmed entry point for new-api (AGPL-3.0, see LICENSE and NOTICE in this
// directory). Upstream: https://github.com/QuantumNous/new-api
//
// Kept: forwarding chat completions to upstream channels, including retries across
// channels. Removed from the entry point: the web console, registration and login,
// API keys for end users, wallet quota and top-up, and every other product page.
//
// Eva's backend is the only caller. It authenticates with EVA_GATEWAY_KEY and names
// the Eva user in X-Eva-User. The gateway reports token usage in the response and
// never stores Eva users or balances.
package main

import (
	"crypto/subtle"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/controller"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/QuantumNous/new-api/setting/ratio_setting"

	"github.com/gin-gonic/gin"
)

// The relay code expects a caller in the context. Every request gets the same
// synthetic identity, which has no row in any table and no quota to spend.
const syntheticUserId = 1
const syntheticTokenKey = "eva-gateway"

func main() {
	internalKey := os.Getenv("EVA_GATEWAY_KEY")
	if internalKey == "" {
		common.FatalLog(common.LogText("EVA_GATEWAY_KEY must be set: it is the secret Eva's backend uses to call the gateway"))
		return
	}

	common.InitEnv()
	logger.SetupLogger()
	// Error messages are localized, so the relay needs i18n before the first request.
	if err := i18n.Init(); err != nil {
		common.FatalLog(common.LogText("failed to initialize i18n: %s", err.Error()))
		return
	}
	service.InitHttpClient()
	ratio_setting.InitRatioSettings()

	// Eva holds the credit ledger. The gateway neither reserves nor settles anything.
	common.BillingDisabled = true
	common.LogConsumeEnabled = false

	if err := model.InitDB(); err != nil {
		common.FatalLog(common.LogText("failed to initialize database: %s", err.Error()))
		return
	}
	if err := model.InitLogDB(); err != nil {
		common.FatalLog(common.LogText("failed to initialize log database: %s", err.Error()))
		return
	}
	model.InitOptionMap()
	// Models without a price stay usable. Prices are irrelevant while billing is off.
	operation_setting.SelfUseModeEnabled = true

	if err := seedUpstreamChannel(); err != nil {
		common.FatalLog(common.LogText("failed to create the upstream channel: %s", err.Error()))
		return
	}
	model.InitChannelCache()
	go model.SyncChannelCache(common.SyncFrequency)
	model.GetPricing()

	gin.SetMode(gin.ReleaseMode)
	server := gin.New()
	server.Use(gin.Recovery(), middleware.RequestId())

	server.GET("/healthz", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	relay := server.Group("/v1")
	relay.Use(internalAuth(internalKey))
	relay.Use(userRateLimit(userRequestsPerMinute()))
	relay.GET("/models", func(c *gin.Context) {
		controller.ListModels(c, constant.ChannelTypeOpenAI)
	})
	relay.POST("/chat/completions", middleware.Distribute(), func(c *gin.Context) {
		controller.Relay(c, types.RelayFormatOpenAI)
	})
	relay.POST("/completions", middleware.Distribute(), func(c *gin.Context) {
		controller.Relay(c, types.RelayFormatOpenAI)
	})

	port := os.Getenv("PORT")
	if port == "" {
		port = "3000"
	}
	common.SysLog(common.LogText("Eva model gateway listening on port %s", port))
	if err := server.Run(":" + port); err != nil {
		common.FatalLog(common.LogText("failed to start server: %s", err.Error()))
	}
}

// Only Eva's backend may call the gateway. X-Eva-User is the Eva account the call is
// made for. It is used for rate limiting only and is never written to the database.
func internalAuth(internalKey string) gin.HandlerFunc {
	return func(c *gin.Context) {
		authorization := c.Request.Header.Get("Authorization")
		if !strings.HasPrefix(authorization, "Bearer ") ||
			subtle.ConstantTimeCompare([]byte(strings.TrimPrefix(authorization, "Bearer ")), []byte(internalKey)) != 1 {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{
				"error": gin.H{"message": "invalid gateway key", "type": "eva_gateway_unauthorized"},
			})
			return
		}
		c.Set("id", syntheticUserId)
		c.Set("token_id", 0)
		c.Set("token_key", syntheticTokenKey)
		c.Set("token_name", "eva-gateway")
		c.Set("token_unlimited_quota", true)
		c.Set("token_model_limit_enabled", false)
		c.Set("specific_channel_id", "")

		user := &model.UserBase{
			Id:       syntheticUserId,
			Username: "eva-gateway",
			Group:    "default",
			Status:   common.UserStatusEnabled,
		}
		user.WriteContext(c)
		common.SetContextKey(c, constant.ContextKeyUsingGroup, "default")

		token := &model.Token{
			Id:             0,
			UserId:         syntheticUserId,
			Key:            syntheticTokenKey,
			Name:           "eva-gateway",
			Status:         common.TokenStatusEnabled,
			ExpiredTime:    -1,
			UnlimitedQuota: true,
		}
		if err := middleware.SetupContextForToken(c, token, syntheticTokenKey); err != nil {
			c.AbortWithStatusJSON(http.StatusInternalServerError, gin.H{"error": gin.H{"message": err.Error()}})
			return
		}
		c.Next()
	}
}

func userRequestsPerMinute() int {
	raw, err := strconv.Atoi(os.Getenv("EVA_GATEWAY_USER_RPM"))
	if err != nil || raw <= 0 {
		return 60
	}
	return raw
}

// Requests per Eva user in the last minute. Kept in memory: the gateway runs as a
// single instance, so no shared store is needed.
func userRateLimit(limit int) gin.HandlerFunc {
	var mutex sync.Mutex
	seen := map[string][]int64{}
	now := func() int64 { return time.Now().Unix() }
	return func(c *gin.Context) {
		user := strings.TrimSpace(c.Request.Header.Get("X-Eva-User"))
		if user == "" {
			user = "unknown"
		}
		mutex.Lock()
		recent := seen[user][:0]
		for _, at := range seen[user] {
			if now()-at < 60 {
				recent = append(recent, at)
			}
		}
		if len(recent) >= limit {
			mutex.Unlock()
			c.Header("Retry-After", "60")
			c.AbortWithStatusJSON(http.StatusTooManyRequests, gin.H{
				"error": gin.H{"message": "too many requests for this user, retry in a minute", "type": "rate_limit_exceeded"},
			})
			return
		}
		seen[user] = append(recent, now())
		mutex.Unlock()
		c.Next()
	}
}

// Channels are normally managed from Eva. So that a fresh installation can forward
// requests right away, the first start creates one channel from the environment.
func seedUpstreamChannel() error {
	var count int64
	if err := model.DB.Model(&model.Channel{}).Count(&count).Error; err != nil {
		return err
	}
	if count > 0 {
		return nil
	}
	baseURL := strings.TrimSuffix(strings.TrimSpace(os.Getenv("EVA_GATEWAY_UPSTREAM_URL")), "/")
	// Eva-style base URLs end with /v1. The gateway adds /v1 itself when forwarding.
	baseURL = strings.TrimSuffix(baseURL, "/v1")
	models := strings.Join(splitList(os.Getenv("EVA_GATEWAY_UPSTREAM_MODELS")), ",")
	if baseURL == "" || models == "" {
		common.SysLog(common.LogText("no upstream channel yet: set EVA_GATEWAY_UPSTREAM_URL, EVA_GATEWAY_UPSTREAM_KEY and EVA_GATEWAY_UPSTREAM_MODELS"))
		return nil
	}
	channel := &model.Channel{
		Type:        constant.ChannelTypeOpenAI,
		Name:        "upstream",
		Key:         os.Getenv("EVA_GATEWAY_UPSTREAM_KEY"),
		Status:      common.ChannelStatusEnabled,
		BaseURL:     &baseURL,
		Models:      models,
		Group:       "default",
		CreatedTime: common.GetTimestamp(),
	}
	return channel.Insert()
}

func splitList(raw string) []string {
	var out []string
	for _, item := range strings.Split(raw, ",") {
		if item = strings.TrimSpace(item); item != "" {
			out = append(out, item)
		}
	}
	return out
}
