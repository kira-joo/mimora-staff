import { describe, expect, it } from "vitest";
import { newsletterConfirmationEmail, passwordResetEmail, staffInvitationEmail, verifyEmailEmail } from "./auth-emails";
import { buildLink, durationPhrase, escapeHtml, oneLine, type MailLocale } from "./layout";
import { ORDER_EMAIL_KINDS, orderEmail, type OrderEmailInput } from "./order-emails";

const LOCALES: MailLocale[] = ["ar", "en"];
const TOKEN = "tkn_aB3dE5gH7jK9mN1pQ3sT5vW7yZ9-_";
const XSS = `<img src=x onerror="alert(1)">&"'`;

const auth = (locale: MailLocale, storeName = "Hirfa") => ({ locale, storeName, token: TOKEN, expiresInMinutes: 60, storefrontUrl: "https://shop.example" });

describe("account emails", () => {
  it.each(LOCALES)("verification email (%s): a link with ?token=, in the right language and direction, token not in the subject", (locale) => {
    const mail = verifyEmailEmail(auth(locale));
    const url = `https://shop.example/${locale}/verify-email?token=${TOKEN}`;
    expect(mail.text).toContain(url);
    expect(mail.html).toContain(`href="${url}"`);
    expect(mail.subject).not.toContain(TOKEN);
    expect(mail.subject).toContain("Hirfa");
    expect(mail.html).toContain(`lang="${locale}" dir="${locale === "ar" ? "rtl" : "ltr"}"`);
    expect(mail.text.length).toBeGreaterThan(20);
    expect(locale === "ar" ? /[؀-ۿ]/.test(mail.subject) : /^[\x00-\x7F—]+$/.test(mail.subject)).toBe(true);
  });

  it.each(LOCALES)("password reset email (%s): links to /reset-password?token=, token not in the subject", (locale) => {
    const mail = passwordResetEmail(auth(locale));
    expect(mail.text).toContain(`https://shop.example/${locale}/reset-password?token=${TOKEN}`);
    expect(mail.html).toContain(`/${locale}/reset-password?token=${TOKEN}`);
    expect(mail.subject).not.toContain(TOKEN);
    expect(mail.html).toContain(`dir="${locale === "ar" ? "rtl" : "ltr"}"`);
  });

  it.each(LOCALES)("staff invitation (%s): links to the console's /accept-invite?token=", (locale) => {
    const mail = staffInvitationEmail({ locale, storeName: "Hirfa", token: TOKEN, expiresInMinutes: 60, backofficeUrl: "https://console.shop.example/", inviteeName: "Mona" });
    expect(mail.text).toContain(`https://console.shop.example/accept-invite?token=${TOKEN}`);
    expect(mail.html).toContain("Mona");
    expect(mail.subject).not.toContain(TOKEN);
  });

  it.each(LOCALES)("newsletter confirmation (%s): links to /newsletter/confirm?token=, token not in the subject, says nothing is subscribed yet", (locale) => {
    const mail = newsletterConfirmationEmail(auth(locale));
    const url = `https://shop.example/${locale}/newsletter/confirm?token=${TOKEN}`;
    expect(mail.text).toContain(url);
    expect(mail.html).toContain(`href="${url}"`);
    expect(mail.subject).not.toContain(TOKEN);
    expect(mail.html).toContain(`dir="${locale === "ar" ? "rtl" : "ltr"}"`);
    expect(locale === "ar" ? /[؀-ۿ]/.test(mail.subject) : /^[\x00-\x7F—]+$/.test(mail.subject)).toBe(true);
  });

  it("an Arabic email carries Arabic text and the RTL wrapper on the table, not just the page", () => {
    const mail = verifyEmailEmail(auth("ar"));
    expect(mail.html).toMatch(/<table[^>]*dir="rtl"/);
    expect(mail.html).toContain("text-align:right");
    expect(mail.html).toContain("أكّد بريدك الإلكتروني");
  });

  it.each(LOCALES)("escapes a hostile store name in html (%s) and keeps it out of the subject's line structure", (locale) => {
    const mail = verifyEmailEmail(auth(locale, `${XSS}\r\nBcc: attacker@example.com`));
    expect(mail.html).not.toContain("<img");
    expect(mail.html).toContain("&lt;img");
    expect(mail.subject).not.toMatch(/[\r\n]/);
  });

  it("the token is URL-encoded in the link, so odd characters cannot break out of the query", () => {
    const mail = passwordResetEmail({ ...auth("en"), token: "a b&c=d" });
    expect(mail.text).toContain("token=a+b%26c%3Dd");
  });

  it("the visible link and the href are both present (the button can fail; the text link cannot)", () => {
    const mail = verifyEmailEmail(auth("en"));
    const url = `https://shop.example/en/verify-email?token=${TOKEN}`;
    expect(mail.html.split(escapeHtml(url)).length - 1).toBeGreaterThanOrEqual(2);
  });
});

const order = (kind: OrderEmailInput["kind"], locale: MailLocale, overrides: Partial<OrderEmailInput> = {}): OrderEmailInput => ({
  kind,
  locale,
  storeName: "Hirfa",
  orderNumber: "ORD-1042",
  total: "EGP 250.00",
  ...overrides,
});

describe("order emails", () => {
  const cases = ORDER_EMAIL_KINDS.flatMap((kind) => LOCALES.map((locale) => [kind, locale] as const));

  it("covers ten kinds", () => {
    expect(ORDER_EMAIL_KINDS).toHaveLength(10);
  });

  it.each(LOCALES)("order-collected (%s) says collected, not delivered — it is a pickup message", (locale) => {
    const mail = orderEmail(order("order-collected", locale));
    expect(mail.subject).toContain("ORD-1042");
    if (locale === "en") {
      expect(mail.subject).toBe("Order ORD-1042 was collected");
      expect(mail.text).toContain("collected order ORD-1042");
      expect(mail.text.toLowerCase()).not.toContain("delivered");
    } else {
      expect(mail.text).toContain("استلمت طلبك رقم ORD-1042");
      expect(mail.text).not.toContain("توصيل");
    }
  });

  it.each(cases)("%s (%s): a subject with the order number, a text part, an html part, and the right direction", (kind, locale) => {
    const mail = orderEmail(order(kind, locale, { reason: "Blurry", refundAmount: "EGP 50.00", pickup: { name: "Main store", address: "1 Nile St" } }));
    expect(mail.subject).toContain("ORD-1042");
    expect(mail.subject).not.toMatch(/[\r\n]/);
    expect(mail.text).toContain("ORD-1042");
    expect(mail.html).toContain("ORD-1042");
    expect(mail.html).toContain(`lang="${locale}" dir="${locale === "ar" ? "rtl" : "ltr"}"`);
    if (locale === "ar") expect(mail.subject).toMatch(/[؀-ۿ]/);
    expect(mail.html).toMatch(/^<!doctype html>/);
  });

  it.each(cases)("%s (%s): never contains a token-shaped link — order emails carry no credential", (kind, locale) => {
    const mail = orderEmail(order(kind, locale));
    expect(mail.text + mail.html).not.toMatch(/token=/);
  });

  it.each(LOCALES)("payment-rejected (%s) shows the reason, escaped", (locale) => {
    const mail = orderEmail(order("payment-rejected", locale, { reason: XSS }));
    expect(mail.html).not.toContain("<img");
    expect(mail.html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(mail.text).toContain(XSS); // plain text is not HTML: it is shown literally
  });

  it.each(LOCALES)("ready-for-pickup (%s) shows where to collect, escaped", (locale) => {
    const mail = orderEmail(order("order-ready-for-pickup", locale, { pickup: { name: `Shop <b>1</b>`, address: "1 Nile St & Co" } }));
    expect(mail.html).toContain("Shop &lt;b&gt;1&lt;/b&gt;");
    expect(mail.html).toContain("1 Nile St &amp; Co");
    expect(mail.html).not.toContain("<b>1</b>");
  });

  it.each(LOCALES)("escapes a hostile customer name, store name and contact email (%s)", (locale) => {
    const mail = orderEmail(order("order-placed", locale, { customerName: XSS, storeName: XSS, contactEmail: `a<script>@x.example` }));
    expect(mail.html).not.toContain("<img");
    expect(mail.html).not.toContain("<script>");
  });

  it("refund-recorded shows the amount in both locales", () => {
    for (const locale of LOCALES) expect(orderEmail(order("refund-recorded", locale, { refundAmount: "EGP 50.00" })).text).toContain("EGP 50.00");
  });

  it("the cancellation email does not leak the cancellation reason (it may be internal)", () => {
    const mail = orderEmail(order("order-cancelled", "en", { reason: "fraud suspected" }));
    expect(mail.text + mail.html).not.toContain("fraud suspected");
  });

  it("an order email still renders when optional parts are absent", () => {
    expect(() => orderEmail(order("order-ready-for-pickup", "en"))).not.toThrow();
    expect(() => orderEmail(order("refund-recorded", "ar"))).not.toThrow();
  });
});

describe("layout helpers", () => {
  it("buildLink joins with one slash and never drops the base's own path", () => {
    expect(buildLink("https://shop.example/", "/ar/verify-email", { token: "x" })).toBe("https://shop.example/ar/verify-email?token=x");
    expect(buildLink("https://shop.example/store", "ar/verify-email", { token: "x" })).toBe("https://shop.example/store/ar/verify-email?token=x");
  });
  it("oneLine collapses newlines", () => {
    expect(oneLine("a\r\nb\n c")).toBe("a b c");
  });
  it("durationPhrase speaks both languages", () => {
    expect(durationPhrase(60, "en")).toBe("1 hour");
    expect(durationPhrase(120, "en")).toBe("2 hours");
    expect(durationPhrase(30, "en")).toBe("30 minutes");
    expect(durationPhrase(60, "ar")).toBe("ساعة واحدة");
    expect(durationPhrase(180, "ar")).toBe("3 ساعات");
    expect(durationPhrase(720, "ar")).toBe("12 ساعة");
    expect(durationPhrase(30, "ar")).toBe("30 دقيقة");
  });
});

describe("order emails for a deposit-policy order", () => {
  const policy = (overrides: Partial<NonNullable<OrderEmailInput["policy"]>> = {}): NonNullable<OrderEmailInput["policy"]> => ({
    depositRequired: "EGP 105.00",
    amountReceived: "EGP 0.00",
    depositOutstanding: "EGP 105.00",
    remainingBalance: "EGP 210.00",
    balanceAfterDeposit: "EGP 105.00",
    depositMet: false,
    paidInFull: false,
    ...overrides,
  });
  const mail = (kind: OrderEmailInput["kind"], locale: "en" | "ar", overrides: Partial<NonNullable<OrderEmailInput["policy"]>> = {}) =>
    orderEmail({ kind, locale, storeName: "Mimora", orderNumber: "ORD-000042", total: "EGP 210.00", policy: policy(overrides) });
  const everything = (rendered: ReturnType<typeof orderEmail>) => `${rendered.subject}\n${rendered.text}\n${rendered.html}`;

  it("order-placed states the deposit, that it is paid by InstaPay or Vodafone Cash with the receipt uploaded, and that confirmation follows verification", () => {
    const en = mail("order-placed", "en").text;
    expect(en).toContain("EGP 105.00");
    expect(en).toMatch(/InstaPay or Vodafone Cash/);
    expect(en).toMatch(/upload the receipt from your order page/);
    expect(en).toMatch(/confirmed only after we verify the payment/);
    expect(en).toMatch(/remaining balance \(EGP 105.00\) is to be transferred before shipping/);
    const ar = mail("order-placed", "ar").text;
    for (const term of ["العربون", "إنستاباي", "فودافون كاش", "EGP 105.00", "المبلغ المتبقي"]) expect(ar).toContain(term);
    expect(ar).toMatch(/التحقق من الدفع/);
  });

  it("order-placed omits the balance line when the deposit already covers the whole total", () => {
    expect(mail("order-placed", "en", { balanceAfterDeposit: undefined }).text).not.toMatch(/remaining balance/);
  });

  it("payment-verified (deposit met, balance left): amount verified now, total received, balance before shipping — never 'paid in full'", () => {
    const rendered = mail("payment-verified", "en", { amountVerifiedNow: "EGP 105.00", amountReceived: "EGP 105.00", depositMet: true, depositOutstanding: "EGP 0.00", remainingBalance: "EGP 105.00" });
    expect(rendered.text).toContain("EGP 105.00 of your payment");
    expect(rendered.text).toMatch(/Total received so far: EGP 105.00/);
    expect(rendered.text).toMatch(/The deposit is met\. The remaining balance of EGP 105\.00 is to be transferred before shipping/);
    expect(everything(rendered)).not.toMatch(/paid in full/i);
    const ar = mail("payment-verified", "ar", { amountVerifiedNow: "EGP 105.00", amountReceived: "EGP 105.00", depositMet: true, remainingBalance: "EGP 105.00" }).text;
    for (const term of ["المبلغ المستلم", "العربون", "المبلغ المتبقي", "قبل الشحن"]) expect(ar).toContain(term);
  });

  it("payment-verified (deposit not met): says how much of the deposit is still outstanding", () => {
    const rendered = mail("payment-verified", "en", { amountVerifiedNow: "EGP 50.00", amountReceived: "EGP 50.00", depositOutstanding: "EGP 55.00", remainingBalance: "EGP 160.00" });
    expect(rendered.text).toMatch(/required deposit is not complete yet — EGP 55\.00 is still outstanding/);
    expect(everything(rendered)).not.toMatch(/paid in full/i);
    expect(mail("payment-verified", "ar", { amountReceived: "EGP 50.00", depositOutstanding: "EGP 55.00" }).text).toContain("لم يكتمل العربون");
  });

  it("payment-verified says 'paid in full' only when nothing remains", () => {
    const rendered = mail("payment-verified", "en", { amountReceived: "EGP 210.00", depositMet: true, depositOutstanding: "EGP 0.00", remainingBalance: "EGP 0.00", paidInFull: true });
    expect(rendered.text).toMatch(/paid in full/i);
    expect(mail("payment-verified", "ar", { depositMet: true, remainingBalance: "EGP 0.00", paidInFull: true }).text).toContain("بالكامل");
  });

  it("order-confirmed says the deposit was verified and, when a balance remains, that it is to be transferred before shipping", () => {
    const en = mail("order-confirmed", "en", { amountReceived: "EGP 105.00", depositMet: true, remainingBalance: "EGP 105.00" }).text;
    expect(en).toMatch(/verified your deposit/);
    expect(en).toMatch(/remaining balance of EGP 105\.00 is to be transferred before shipping/);
    expect(mail("order-confirmed", "en", { paidInFull: true, remainingBalance: "EGP 0.00" }).text).not.toMatch(/remaining balance/);
    expect(mail("order-confirmed", "ar", { remainingBalance: "EGP 105.00" }).text).toContain("المبلغ المتبقي");
  });

  it("no message for a stamped order mentions cash or COD", () => {
    for (const kind of ORDER_EMAIL_KINDS) {
      for (const locale of ["en", "ar"] as const) {
        const text = everything(mail(kind, locale, { depositMet: true }));
        expect(text, `${kind}/${locale}`).not.toMatch(/\bCOD\b|cash on delivery|pay(ment)? in cash|collect payment|pay on delivery|الدفع عند الاستلام|نقدًا/i);
      }
    }
  });

  it("LEGACY: with no policy, every message renders exactly as before", () => {
    const base = { locale: "en" as const, storeName: "Mimora", orderNumber: "ORD-000042", total: "EGP 210.00" };
    expect(orderEmail({ ...base, kind: "order-placed" }).text).toContain("We have received order ORD-000042 (EGP 210.00). We will keep you posted");
    expect(orderEmail({ ...base, kind: "order-confirmed" }).text).toContain("We have confirmed order ORD-000042 and are getting it ready.");
    expect(orderEmail({ ...base, kind: "payment-verified" }).text).toContain("We have verified your payment for order ORD-000042. Thank you.");
    expect(orderEmail({ ...base, kind: "payment-verified" }).text).not.toMatch(/deposit/i);
  });
});
