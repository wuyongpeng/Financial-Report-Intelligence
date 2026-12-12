/**
 * PII redaction for model requests.
 *
 * Prompt builders wrap text the user wrote with userAuthored(). The single model exit
 * (llm-gate) then replaces personal data inside those spans before anything is sent.
 * Report text and structured data are never wrapped, so their figures stay intact.
 */

const MARK_START = '\uE000';
const MARK_END = '\uE001';
const MARKED_SPAN = new RegExp(`${MARK_START}([\\s\\S]*?)${MARK_END}`, 'g');
const STRAY_MARK = new RegExp(`[${MARK_START}${MARK_END}]`, 'g');

type Detector = {
  label: string;
  pattern: RegExp;
  /** Reject digit sequences that only look like the real thing. */
  valid?: (value: string) => boolean;
};

/** Not followed by an amount unit, so an 11-digit figure in yuan stays as it is. */
const PHONE = /(?<![\d.,])(?:\+?86[-\s]?)?1[3-9]\d(?:[-\s]?\d{4}){2}(?![\d.,]|元|股|美元|港元|万元|亿元|人|次)/g;
const ID_NUMBER = /(?<![\dXx])[1-9]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![\dXx])/g;
const BANK_CARD = /(?<![\d.,-])(?:\d[ -]?){15,18}\d(?![\d.,-])/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;

const ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
const ID_CHECKS = '10X98765432';

/** GB 11643 check digit, which makes a false match on figures or codes very unlikely. */
function isValidIdNumber(value: string) {
  const digits = value.slice(0, 17);
  if (!/^\d{17}$/.test(digits)) return false;
  let sum = 0;
  for (let index = 0; index < 17; index++) sum += Number(digits[index]) * ID_WEIGHTS[index];
  return ID_CHECKS[sum % 11] === value[17].toUpperCase();
}

/** Luhn check for 16-19 digit card numbers. */
function isValidBankCard(value: string) {
  const digits = value.replace(/\D/g, '');
  if (digits.length < 16 || digits.length > 19) return false;
  let sum = 0;
  let doubleDigit = false;
  for (let index = digits.length - 1; index >= 0; index--) {
    let digit = Number(digits[index]);
    if (doubleDigit) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    doubleDigit = !doubleDigit;
  }
  return sum % 10 === 0;
}

const DETECTORS: Detector[] = [
  { label: '身份证号', pattern: ID_NUMBER, valid: isValidIdNumber },
  { label: '银行卡号', pattern: BANK_CARD, valid: isValidBankCard },
  { label: '手机号', pattern: PHONE },
  { label: '邮箱', pattern: EMAIL },
];

/**
 * Redact personal data in one piece of text. The same value always gets the same
 * placeholder within a redactor, so the model can still tell two values apart.
 */
export function createPiiRedactor() {
  const placeholders = new Map<string, string>();
  const counts = new Map<string, number>();
  return (text: string): string => {
    let out = text;
    for (const detector of DETECTORS) {
      out = out.replace(detector.pattern, (match) => {
        if (detector.valid && !detector.valid(match)) return match;
        const known = placeholders.get(match);
        if (known) return known;
        const count = (counts.get(detector.label) ?? 0) + 1;
        counts.set(detector.label, count);
        const placeholder = `〔${detector.label}${count}〕`;
        placeholders.set(match, placeholder);
        return placeholder;
      });
    }
    return out;
  };
}

export function redactPii(text: string) {
  return createPiiRedactor()(text);
}

/** Declare that a prompt builder is about to insert text written by the user. */
export function userAuthored(text: string) {
  return MARK_START + text.replace(STRAY_MARK, '') + MARK_END;
}

/** Redact every marked span and drop any leftover marker, so none of them reaches the model. */
export function redactMarkedText(text: string, redact = createPiiRedactor()) {
  return text.replace(MARKED_SPAN, (_match, inner: string) => redact(inner)).replace(STRAY_MARK, '');
}

/** Apply redaction to the messages of a chat-completions style body. */
export function redactMessageContent(content: unknown, redact: (text: string) => string): unknown {
  if (typeof content === 'string') return redactMarkedText(content, redact);
  if (!Array.isArray(content)) return content;
  return content.map((part) => {
    if (!part || typeof part !== 'object' || typeof (part as { text?: unknown }).text !== 'string') return part;
    return { ...(part as Record<string, unknown>), text: redactMarkedText((part as { text: string }).text, redact) };
  });
}
