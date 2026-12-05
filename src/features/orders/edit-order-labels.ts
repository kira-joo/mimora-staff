const en = {
  edit: "Edit Order", language: "العربية", heading: "Edit order", explanation: "Review the server-calculated totals before saving.",
  items: "Items", quantity: "Quantity", remove: "Remove", search: "Search catalog products", empty: "No matching products", variant: "Variant", choose: "Choose…",
  add: "Add item", stock: "Available", notes: "Order notes", delivery: "Delivery address and contact", zone: "Delivery zone",
  recipientName: "Recipient", phone: "Phone", addressLine1: "Address", addressLine2: "Address line 2", city: "City",
  governorate: "Governorate", postalCode: "Postal code", preview: "Review changes", save: "Save changes",
  cancel: "Close", loading: "Loading order…", loadError: "Could not load this order for editing.", changes: "Proposed changes",
  old: "Current", next: "Updated", subtotal: "Subtotal", discount: "Discount", shippingFee: "Shipping",
  giftWrapFee: "Gift wrap", tax: "Tax", total: "New order total", totalChange: "Change in order total",
  noStock: "No available stock",
  changedAddress: "Delivery address updated", changedNotes: "Order notes updated",
  // Deposit-policy orders only.
  paymentHeading: "Payment after this change", depositRequired: "Deposit required", amountReceived: "Amount received",
  amountReceivedKept: "Verified money is never changed by an edit", depositOutstanding: "Deposit outstanding", remainingBalance: "Remaining balance",
  overpaid: "Overpaid", overpaidNote: "The customer has paid more than the new total. Any refund is recorded separately — nothing is returned automatically.",
  paymentStatus: "Payment status", statusWillBecome: "Payment status will become",
  stockNotAdjusted: "This order has already left the warehouse or been cancelled. Saving changes its items and totals only: stock is not adjusted, and its status, tracking and dates stay as they are.",
  paymentStatusNames: {
    NOT_REQUIRED: "Cash on delivery", AWAITING_PAYMENT: "Awaiting payment", SUBMITTED: "Proof submitted", PARTIALLY_PAID: "Partially paid",
    VERIFIED: "Verified", REJECTED: "Rejected", REFUNDED: "Refunded",
  } as Record<string, string>,
  stockNotAdjustedSaved: "Order updated — stock was not adjusted",
};

export const orderEditLabels = {
  en,
  ar: {
    edit: "تعديل الطلب", language: "English", heading: "تعديل الطلب", explanation: "راجع الإجمالي المحسوب قبل حفظ التغييرات.",
    items: "المنتجات", quantity: "الكمية", remove: "إزالة", search: "ابحث عن منتج", empty: "لا توجد منتجات مطابقة", variant: "خيارات المنتج", choose: "اختر…",
    add: "إضافة منتج", stock: "المتوفر", notes: "ملاحظات الطلب", delivery: "عنوان التوصيل وبيانات الاتصال", zone: "منطقة التوصيل",
    recipientName: "اسم المستلم", phone: "الهاتف", addressLine1: "العنوان", addressLine2: "عنوان إضافي", city: "المدينة",
    governorate: "المحافظة", postalCode: "الرمز البريدي", preview: "مراجعة التغييرات", save: "حفظ التغييرات",
    cancel: "إغلاق", loading: "جارٍ تحميل الطلب…", loadError: "تعذر تحميل الطلب للتعديل.", changes: "التغييرات المقترحة",
    old: "الحالي", next: "بعد التعديل", subtotal: "المجموع الفرعي", discount: "الخصم", shippingFee: "الشحن",
    giftWrapFee: "تغليف الهدايا", tax: "الضريبة", total: "إجمالي الطلب الجديد", totalChange: "التغيير في إجمالي الطلب",
    noStock: "غير متوفر في المخزون",
    changedAddress: "تم تحديث عنوان التوصيل", changedNotes: "تم تحديث ملاحظات الطلب",
    paymentHeading: "الدفع بعد هذا التعديل", depositRequired: "العربون المطلوب", amountReceived: "المبلغ المستلم",
    amountReceivedKept: "التعديل لا يغيّر المبالغ التي تم التحقق منها", depositOutstanding: "العربون المتبقي", remainingBalance: "المبلغ المتبقي",
    overpaid: "مبلغ زائد", overpaidNote: "دفع العميل أكثر من الإجمالي الجديد. يُسجَّل أي استرداد بشكل منفصل — لا يُرَدّ أي مبلغ تلقائيًا.",
    paymentStatus: "حالة الدفع", statusWillBecome: "ستصبح حالة الدفع",
    stockNotAdjusted: "خرج هذا الطلب من المخزن بالفعل أو تم إلغاؤه. الحفظ يغيّر المنتجات والإجماليات فقط: لا يتم تعديل المخزون، وتبقى الحالة والتتبع والمواعيد كما هي.",
    paymentStatusNames: {
      NOT_REQUIRED: "الدفع عند الاستلام", AWAITING_PAYMENT: "في انتظار الدفع", SUBMITTED: "تم إرسال الإيصال", PARTIALLY_PAID: "مدفوع جزئيًا",
      VERIFIED: "تم التحقق", REJECTED: "مرفوض", REFUNDED: "تم الاسترداد",
    } as Record<string, string>,
    stockNotAdjustedSaved: "تم تحديث الطلب — لم يتم تعديل المخزون",
  } satisfies typeof en,
};
