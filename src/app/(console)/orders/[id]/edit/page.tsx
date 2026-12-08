import { PermissionGuard } from "@kira-joo/frontend-toolkit-tailwind/primitives";
import type { Metadata } from "next";
import { AppPermission, CustomPermission } from "src/common/authorization/authorization-registry";
import { NoAccess } from "src/components/no-access";
import { AdminOrderEditorView } from "src/features/orders/admin-edit/admin-order-editor";

export const metadata: Metadata = { title: "Edit order" };

/** The Admin Order Editor. The API checks Order.edit and Order.read-one again on every call; this only decides what to show. */
export default async function EditOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <PermissionGuard permission={AppPermission.ORDER.READ_ONE} fallback={<NoAccess />}>
      <PermissionGuard permission={CustomPermission.ORDER_EDIT} fallback={<NoAccess />}>
        <AdminOrderEditorView id={id} />
      </PermissionGuard>
    </PermissionGuard>
  );
}
