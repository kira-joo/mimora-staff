const en = {
  edit: "Edit Order", language: "العربية", heading: "Edit order", explanation: "Review the server-calculated totals before saving.",
  items: "Items", quantity: "Quantity", remove: "Remove", search: "Search catalog products", empty: "No matching products", variant: "Variant", choose: "Choose…",
  add: "Add item", stock: "Available", notes: "Order notes", delivery: "Delivery address and contact", zone: "Delivery zone",
  recipientName: "Recipient", phone: "Phone", addressLine1: "Address", addressLine2: "Address line 2", city: "City",
  governorate: "Governorate", postalCode: "Postal code", preview: "Review changes", save: "Save changes",
  cancel: "Close", loading: "Loading order…", loadError: "Could not load this order for editing.", changes: "Proposed changes",
  old: "Current", next: "Updated", subtotal: "Subtotal", discount: "Discount", shippingFee: "Shipping",
  giftWrapFee: "Gift wrap", tax: "Tax", total: "Total due on delivery", totalChange: "Change in amount due",
  noStock: "No available stock", paymentLocked: "Only unpaid cash-on-delivery orders can be edited.", fulfilmentLocked: "Editing is closed once an order is ready or handed over.",
  changedAddress: "Delivery address updated", changedNotes: "Order notes updated",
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
    giftWrapFee: "تغليف الهدايا", tax: "الضريبة", total: "المبلغ المستحق عند الاستلام", totalChange: "التغيير في المبلغ المستحق",
    noStock: "غير متوفر في المخزون", paymentLocked: "يمكن تعديل الطلبات غير المدفوعة التي تُدفع عند الاستلام فقط.",
    fulfilmentLocked: "لا يمكن تعديل الطلب بعد تجهيزه للاستلام أو تسليمه.",
    changedAddress: "تم تحديث عنوان التوصيل", changedNotes: "تم تحديث ملاحظات الطلب",
  } satisfies typeof en,
};
