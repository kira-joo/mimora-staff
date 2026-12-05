import { oneLine, renderEmailHtml, renderEmailText, type EmailContent, type MailLocale, type RenderedEmail } from "./layout";

/**
 * Order lifecycle emails to the customer. One function, one `kind` per message.
 * Money arrives already formatted (`moneyView(currency, locale)` at the call
 * site) — a template never touches a number — and every merchant or customer
 * string is escaped by the layout.
 *
 * No tracking link: a guest's order page needs a token this email does not
 * carry, and a link that works for some recipients is worse than none.
 */
export type OrderEmailKind =
  | "order-placed"
  | "order-confirmed"
  | "payment-verified"
  | "payment-rejected"
  | "order-shipped"
  | "order-ready-for-pickup"
  | "order-collected"
  | "order-delivered"
  | "order-cancelled"
  | "refund-recorded";

export const ORDER_EMAIL_KINDS: readonly OrderEmailKind[] = [
  "order-placed",
  "order-confirmed",
  "payment-verified",
  "payment-rejected",
  "order-shipped",
  "order-ready-for-pickup",
  "order-collected",
  "order-delivered",
  "order-cancelled",
  "refund-recorded",
];

export interface OrderEmailInput {
  kind: OrderEmailKind;
  locale: MailLocale;
  storeName: string;
  orderNumber: string;
  customerName?: string;
  /** Formatted order total, e.g. "EGP 250.00". */
  total: string;
  /** `payment-rejected`: the reason staff gave — shown to the customer by design (the storefront shows it too). */
  reason?: string;
  /** `refund-recorded`: the formatted refunded amount. */
  refundAmount?: string;
  /** `order-ready-for-pickup`: where to collect. */
  pickup?: { name: string; address: string };
  /** The store's contact email, for the footer. */
  contactEmail?: string;
  /**
   * Present only for an order placed under the deposit policy; money already formatted. A legacy order passes none of
   * this and every message renders exactly as it always did. Stamped orders never mention cash on delivery.
   */
  policy?: OrderEmailPolicyInput;
}

export interface OrderEmailPolicyInput {
  depositRequired: string;
  /** Total verified so far. */
  amountReceived: string;
  /** `payment-verified`: the amount staff verified by this verification. */
  amountVerifiedNow?: string;
  depositOutstanding: string;
  remainingBalance: string;
  /** What remains of the total once the deposit is paid; absent when the deposit already covers the whole total. */
  balanceAfterDeposit?: string;
  depositMet: boolean;
  /** True only when nothing of the total is left to pay — the only case a message may say "paid in full". */
  paidInFull: boolean;
}

interface Copy {
  subject: string;
  heading: string;
  lead: string;
  extra?: string[];
}

/** Messages whose wording changes for a deposit-policy order; `undefined` means the usual copy applies. */
function policyCopyFor(input: OrderEmailInput, policy: OrderEmailPolicyInput): Copy | undefined {
  const n = input.orderNumber;
  const ar = input.locale === "ar";
  switch (input.kind) {
    case "order-placed":
      return ar
        ? {
            subject: `استلمنا طلبك رقم ${n}`,
            heading: "شكرًا لطلبك",
            lead: `استلمنا طلبك رقم ${n} بقيمة ${input.total}. لتأكيد الطلب، حوّل العربون وقيمته ${policy.depositRequired} عبر إنستاباي أو فودافون كاش، ثم ارفع إيصال التحويل من صفحة طلبك.`,
            extra: ["لا يتم تأكيد طلبك إلا بعد التحقق من الدفع.", ...(policy.balanceAfterDeposit ? [`يُحوَّل المبلغ المتبقي (${policy.balanceAfterDeposit}) قبل الشحن.`] : [])],
          }
        : {
            subject: `We received your order ${n}`,
            heading: "Thank you for your order",
            lead: `We have received order ${n} (${input.total}). To confirm it, please transfer the deposit of ${policy.depositRequired} by InstaPay or Vodafone Cash, then upload the receipt from your order page.`,
            extra: ["Your order is confirmed only after we verify the payment.", ...(policy.balanceAfterDeposit ? [`The remaining balance (${policy.balanceAfterDeposit}) is to be transferred before shipping.`] : [])],
          };
    case "order-confirmed":
      return ar
        ? {
            subject: `تم تأكيد طلبك رقم ${n}`,
            heading: "تم تأكيد طلبك",
            lead: `أكّدنا طلبك رقم ${n} بعد التحقق من العربون، ونعمل على تجهيزه.`,
            extra: policy.paidInFull ? [] : [`المبلغ المتبقي ${policy.remainingBalance} يُحوَّل قبل الشحن.`],
          }
        : {
            subject: `Your order ${n} is confirmed`,
            heading: "Your order is confirmed",
            lead: `We verified your deposit and confirmed order ${n}. We are getting it ready.`,
            extra: policy.paidInFull ? [] : [`The remaining balance of ${policy.remainingBalance} is to be transferred before shipping.`],
          };
    case "payment-verified": {
      const verifiedNow = policy.amountVerifiedNow;
      if (ar) {
        return {
          subject: `تم استلام دفعتك للطلب رقم ${n}`,
          heading: "تم استلام دفعتك",
          lead: `تحققنا من ${verifiedNow ? `مبلغ ${verifiedNow} من ` : ""}دفعتك للطلب رقم ${n}. إجمالي المبلغ المستلم حتى الآن ${policy.amountReceived}.`,
          extra: policy.depositMet
            ? [policy.paidInFull ? "تم سداد قيمة الطلب بالكامل." : `تم استيفاء العربون. المبلغ المتبقي ${policy.remainingBalance} يُحوَّل قبل الشحن.`]
            : [`لم يكتمل العربون المطلوب بعد، والمتبقي منه ${policy.depositOutstanding}. يرجى تحويله ورفع الإيصال من صفحة طلبك.`],
        };
      }
      return {
        subject: `Payment received for order ${n}`,
        heading: "We received your payment",
        lead: `We verified ${verifiedNow ? `${verifiedNow} of ` : ""}your payment for order ${n}. Total received so far: ${policy.amountReceived}.`,
        extra: policy.depositMet
          ? [policy.paidInFull ? "Your order is now paid in full." : `The deposit is met. The remaining balance of ${policy.remainingBalance} is to be transferred before shipping.`]
          : [`The required deposit is not complete yet — ${policy.depositOutstanding} is still outstanding. Please transfer it and upload the receipt from your order page.`],
      };
    }
    default:
      return undefined;
  }
}

function copyFor(input: OrderEmailInput): Copy {
  const n = input.orderNumber;
  const ar = input.locale === "ar";
  const stamped = input.policy ? policyCopyFor(input, input.policy) : undefined;
  if (stamped) return stamped;
  switch (input.kind) {
    case "order-placed":
      return ar
        ? { subject: `استلمنا طلبك رقم ${n}`, heading: "شكرًا لطلبك", lead: `استلمنا طلبك رقم ${n} بقيمة ${input.total}. سنوافيك بأي تحديث على حالته.` }
        : { subject: `We received your order ${n}`, heading: "Thank you for your order", lead: `We have received order ${n} (${input.total}). We will keep you posted as it progresses.` };
    case "order-confirmed":
      return ar
        ? { subject: `تم تأكيد طلبك رقم ${n}`, heading: "تم تأكيد طلبك", lead: `أكّدنا طلبك رقم ${n} ونعمل على تجهيزه.` }
        : { subject: `Your order ${n} is confirmed`, heading: "Your order is confirmed", lead: `We have confirmed order ${n} and are getting it ready.` };
    case "payment-verified":
      return ar
        ? { subject: `تم استلام دفعتك للطلب رقم ${n}`, heading: "تم استلام دفعتك", lead: `تحققنا من دفعتك للطلب رقم ${n}. شكرًا لك.` }
        : { subject: `Payment received for order ${n}`, heading: "We received your payment", lead: `We have verified your payment for order ${n}. Thank you.` };
    case "payment-rejected":
      return ar
        ? {
            subject: `تعذّر التحقق من دفعتك للطلب رقم ${n}`,
            heading: "تعذّر التحقق من الدفع",
            lead: `لم نتمكن من التحقق من إثبات الدفع للطلب رقم ${n}.`,
            extra: ["يرجى رفع إيصال جديد من صفحة طلبك."],
          }
        : {
            subject: `We could not verify your payment for order ${n}`,
            heading: "We could not verify your payment",
            lead: `We could not verify the payment proof for order ${n}.`,
            extra: ["Please upload a new receipt from your order page."],
          };
    case "order-shipped":
      return ar
        ? { subject: `طلبك رقم ${n} في الطريق إليك`, heading: "طلبك في الطريق", lead: `خرج طلبك رقم ${n} للتوصيل.` }
        : { subject: `Order ${n} is on its way`, heading: "Your order is on its way", lead: `Your order ${n} has been sent out for delivery.` };
    case "order-ready-for-pickup":
      return ar
        ? { subject: `طلبك رقم ${n} جاهز للاستلام`, heading: "طلبك جاهز للاستلام", lead: `طلبك رقم ${n} جاهز للاستلام.` }
        : { subject: `Order ${n} is ready for pickup`, heading: "Your order is ready for pickup", lead: `Your order ${n} is ready for you to collect.` };
    case "order-collected":
      // Pickup's last step. Not "delivered": nothing was delivered, and a pickup customer told so would doubt the message.
      return ar
        ? { subject: `تم استلام طلبك رقم ${n} من المتجر`, heading: "تم تسليم طلبك لك عند الاستلام", lead: `سجّلنا أنك استلمت طلبك رقم ${n} من المتجر. شكرًا لتسوقك معنا.` }
        : { subject: `Order ${n} was collected`, heading: "Thanks for collecting your order", lead: `We have recorded that you collected order ${n}. Thank you for shopping with us.` };
    case "order-delivered":
      return ar
        ? { subject: `تم تسليم طلبك رقم ${n}`, heading: "تم تسليم طلبك", lead: `تم تسليم طلبك رقم ${n}. نتمنى أن ينال إعجابك.` }
        : { subject: `Order ${n} was delivered`, heading: "Your order was delivered", lead: `Your order ${n} has been delivered. We hope you enjoy it.` };
    case "order-cancelled":
      return ar
        ? { subject: `تم إلغاء طلبك رقم ${n}`, heading: "تم إلغاء طلبك", lead: `تم إلغاء طلبك رقم ${n}.`, extra: ["إذا كنت قد دفعت، سيصلك تأكيد منفصل بأي استرداد."] }
        : { subject: `Order ${n} was cancelled`, heading: "Your order was cancelled", lead: `Your order ${n} has been cancelled.`, extra: ["If you already paid, any refund will be confirmed to you separately."] };
    case "refund-recorded":
      return ar
        ? {
            subject: `تم تسجيل استرداد للطلب رقم ${n}`,
            heading: "تم تسجيل الاسترداد",
            lead: input.refundAmount ? `سجّلنا استرداد مبلغ ${input.refundAmount} للطلب رقم ${n}.` : `سجّلنا استرداد للطلب رقم ${n}.`,
            extra: ["قد يستغرق ظهوره في حسابك بعض الوقت."],
          }
        : {
            subject: `Refund recorded for order ${n}`,
            heading: "Your refund was recorded",
            lead: `We have recorded a refund${input.refundAmount ? ` of ${input.refundAmount}` : ""} for order ${n}.`,
            extra: ["It can take a little while to appear with your bank or wallet."],
          };
  }
}

export function orderEmail(input: OrderEmailInput): RenderedEmail {
  const ar = input.locale === "ar";
  const copy = copyFor(input);
  const details: NonNullable<EmailContent["details"]> = [{ label: ar ? "رقم الطلب" : "Order number", value: input.orderNumber }];
  if (input.kind === "payment-rejected" && input.reason) details.push({ label: ar ? "السبب" : "Reason", value: input.reason });
  if (input.kind === "order-ready-for-pickup" && input.pickup) {
    details.push({ label: ar ? "مكان الاستلام" : "Pick up at", value: input.pickup.name }, { label: ar ? "العنوان" : "Address", value: input.pickup.address });
  }
  if (input.policy && input.kind === "order-placed") {
    details.push({ label: ar ? "العربون المطلوب" : "Deposit required", value: input.policy.depositRequired });
  }
  if (input.policy && (input.kind === "payment-verified" || input.kind === "order-confirmed")) {
    details.push(
      { label: ar ? "المبلغ المستلم" : "Amount received", value: input.policy.amountReceived },
      { label: ar ? "المبلغ المتبقي" : "Remaining balance", value: input.policy.remainingBalance }
    );
  }
  if (input.kind === "refund-recorded" && input.refundAmount) details.push({ label: ar ? "المبلغ المسترد" : "Refunded amount", value: input.refundAmount });

  const content: EmailContent = {
    locale: input.locale,
    storeName: input.storeName,
    heading: copy.heading,
    paragraphs: [...(input.customerName ? [ar ? `مرحبًا ${input.customerName}،` : `Hello ${input.customerName},`] : []), copy.lead, ...(copy.extra ?? [])],
    details,
    footnotes: [
      ...(input.contactEmail ? [ar ? `للاستفسار تواصل معنا على ${input.contactEmail}.` : `Questions? Contact us at ${input.contactEmail}.`] : []),
      ar ? "هذه رسالة آلية." : "This is an automated message.",
    ],
  };
  return { subject: oneLine(copy.subject), text: renderEmailText(content), html: renderEmailHtml(content) };
}
