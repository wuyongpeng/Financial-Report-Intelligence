import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function read(path: string) {
  return readFileSync(join(root, path), 'utf8');
}

test('home and company detail place the account avatar next to the overflow menu', () => {
  const home = read('app/page.tsx');
  const detail = read('app/company-detail.tsx');
  assert.match(home, /<AccountMenu \/>/);
  assert.match(home, /<HomeOverflowMenu showSources=\{false\} \/>/);
  assert.match(detail, /<AccountMenu \/>/);
  assert.match(detail, /HomeOverflowMenu showSources=\{false\}/);
});

test('logged-out top-right is a single login button without guest avatar menu', () => {
  const source = read('components/account-access.tsx');
  const css = read('components/account-access.css');
  assert.match(source, /className="acc-login"/);
  assert.match(source, />登录</);
  assert.doesNotMatch(source, /GuestAvatarIcon|strokeDasharray|is-guest/);
  assert.doesNotMatch(source, /title=\{guest \? '访客模式' :/);
  assert.doesNotMatch(source, /当前为访客，数据仅本地 \/ 会话有效，关闭页面会丢失/);
  assert.doesNotMatch(source, /acc-banner|dismissGuestBanner|bannerDismissed/);
  assert.doesNotMatch(css, /acc-banner/);
  const accountClient = read('lib/account-client.ts');
  assert.doesNotMatch(accountClient, /bannerDismissed|dismissGuestBanner|eva-guest-banner-dismissed/);
  assert.doesNotMatch(source, />立即注册</);
  assert.match(source, /没有账号？去注册/);
  assert.match(css, /acc-switch\.is-link/);
  assert.match(css, /#3064db/);
  assert.match(css, /\.acc-login\{/);
  assert.doesNotMatch(source, /系统 AI 今日剩余|未配置自己的模型|系统 AI 次数不限/);
  assert.doesNotMatch(source, /今日可对话 9 次/);
  assert.match(source, /建议注册/);
  assert.match(source, /超过限额/);
  assert.doesNotMatch(source, /可联系管理员修改配额/);
  assert.match(source, /不想注册也可以关闭此窗口/);
  assert.doesNotMatch(css, /#dc2626|#e11d48|#ef4444|cd-red/);
});

test('logged-in avatar menu has icons and drops 服务条款 and 模型设置', () => {
  const source = read('components/account-access.tsx');
  const css = read('components/account-access.css');
  const overflow = read('app/home-overflow-menu.tsx');
  const overflowCss = read('app/home-overflow-menu.css');
  const home = read('app/page.tsx');
  const detail = read('app/company-detail.tsx');
  const prefs = read('app/reader-prefs-dialog.tsx');
  const ownLlm = read('app/own-llm-panel.tsx');
  const legal = read('app/legal/page.tsx');
  const modelsRoute = read('app/api/reader/models/route.ts');
  const meLlm = read('app/api/me/llm/route.ts');

  assert.match(source, />\s*设置\s*</);
  assert.match(source, /发送反馈/);
  assert.doesNotMatch(source, /了解更多/);
  assert.match(source, /帮助中心/);
  assert.doesNotMatch(source, /服务条款/);
  assert.doesNotMatch(source, /href="\/legal"/);
  assert.match(source, /关于Eva/);
  assert.match(source, /href="\/docs"/);
  assert.match(source, /退出登录/);
  assert.doesNotMatch(source, /系统 AI 今日剩余|未配置自己的模型|系统 AI 次数不限/);
  assert.match(source, /<h2>\{account\.username\}<\/h2>/);
  assert.match(css, /\.acc-panel-head h2\{[^}]*font-weight:400/);
  assert.match(css, /\.acc-avatar\.is-user\{background:transparent/);
  assert.match(source, /viewBox="5\.2 5\.6 21\.6 21\.6"/);
  assert.doesNotMatch(source, /注册后可对话 100 次/);
  assert.match(source, /requestHomeMenuAction\('prefs'\)/);
  assert.match(source, /requestHomeMenuAction\('feedback'\)/);
  assert.match(source, /requestHomeMenuAction\('about'\)/);
  assert.doesNotMatch(source, /acc-more-group/);
  assert.doesNotMatch(source, /acc-item-more/);
  assert.doesNotMatch(source, /模型设置/);
  assert.match(source, /name="settings"/);
  assert.match(source, /name="feedback"/);
  assert.match(source, /name="help"/);
  assert.match(source, /name="about"/);
  assert.match(css, /width:max-content/);
  assert.doesNotMatch(source, /acc-flyout/);
  assert.doesNotMatch(css, /acc-flyout/);

  assert.match(overflow, /subscribeHomeMenuActions/);
  assert.match(overflow, /params.get\('feedback'\) === '1'/);
  assert.match(overflow, /subscribeFeedbackDraft/);
  assert.doesNotMatch(overflow, /className="hom-trigger"/);
  assert.doesNotMatch(overflow, /aria-label="更多"/);
  assert.doesNotMatch(overflow, /⋯/);
  assert.match(overflowCss, /\.hom-trigger\{display:none\}/);

  assert.match(home, /<AccountMenu \/>/);
  assert.match(home, /<HomeOverflowMenu showSources=\{false\} \/>/);
  assert.match(detail, /HomeOverflowMenu showSources=\{false\}/);
  assert.match(detail, /cd-legal-foot/);
  assert.match(detail, /投资免责声明/);
  assert.match(detail, /数据来源/);
  assert.match(detail, /隐私政策/);
  assert.match(detail, /LEGAL_PAGES/);

  assert.match(prefs, /<p className="prefs-kicker" id=\{titleId\}>设置<\/p>/);
  assert.match(prefs, /id: 'account', label: '账户'/);
  assert.match(prefs, /useState<PrefsTab>\('account'\)/);
  assert.doesNotMatch(prefs, /偏好设置/);
  assert.match(prefs, /AccountWorkspace/);
  assert.match(prefs, /修改密码/);
  assert.match(prefs, /setWorkspace\('password'\)/);
  assert.match(ownLlm, /LLM模型/);
  assert.match(prefs, /OwnLlmPanel|\/api\/me\/llm/);
  assert.match(ownLlm, /\/api\/me\/llm/);
  assert.match(ownLlm, /\/api\/me\/llm\/models/);
  assert.match(ownLlm, /系统默认模型/);
  assert.match(ownLlm, /预设供应商/);
  assert.match(ownLlm, /模型未配置/);
  assert.match(ownLlm, /填上接口地址、模型名和密钥/);
  assert.doesNotMatch(prefs, /已开启自动切换/);
  assert.doesNotMatch(prefs, /\/api\/reader\/models/);
  assert.doesNotMatch(ownLlm, /\/api\/reader\/models/);
  assert.match(modelsRoute, /请先登录/);
  assert.match(modelsRoute, /appSessionUsername/);
  assert.match(meLlm, /请先登录/);
  assert.match(meLlm, /isAdmin/);
  assert.match(meLlm, /仅管理员可启用系统默认模型/);
  const meLlmModels = read('app/api/me/llm/models/route.ts');
  assert.match(meLlmModels, /请先登录/);
  assert.match(meLlmModels, /listRemoteLlmModels/);
  assert.match(source, /panel: 'history' \| 'delete' \| 'password' \| 'usage'/);
  assert.match(source, /htmlFor="acc-password-current"/);
  assert.match(source, /htmlFor="acc-password-new"/);
  assert.match(source, /htmlFor="acc-password-new-confirm"/);
  assert.match(source, /method: 'PATCH'/);
  assert.match(source, /currentPassword, newPassword, confirmPassword/);

  assert.match(legal, /LEGAL_PAGES\.map/);
  assert.match(legal, /服务条款/);
  assert.match(legal, /legalPath\(page\.slug\)/);
});

test('account provider wraps the app and password fields reuse PasswordInput', () => {
  const providers = read('app/providers.tsx');
  const source = read('components/account-access.tsx');
  const env = read('.env.example');
  assert.match(providers, /<AccountProvider>/);
  assert.match(source, /from '@\/components\/password-input'/);
  assert.match(source, /再次输入密码/);
  assert.match(source, /注册成功/);
  assert.match(env, /UNLIMITED_TOKEN_USERS=/);
  assert.match(env, /ADMIN_PASSWD=/);
  assert.doesNotMatch(env, /ADMIN_PASSWORD=/);
});

test('ask routes enforce quota and register route exists', () => {
  const homeAsk = read('app/api/home/ask/route.ts');
  const chat = read('app/api/chat/route.ts');
  const register = read('app/api/auth/register/route.ts');
  const login = read('app/api/auth/login/route.ts');
  assert.match(homeAsk, /authorizeProductAsk/);
  assert.match(chat, /authorizeProductAsk/);
  assert.match(register, /registerAccount/);
  assert.match(register, /注册成功/);
  assert.match(login, /authenticateAccount/);
  const account = read('app/api/auth/account/route.ts');
  assert.match(account, /export async function PATCH/);
  assert.match(account, /changeAccountPassword/);
});
