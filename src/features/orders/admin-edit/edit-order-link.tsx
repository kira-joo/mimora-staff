"use client";

import { ButtonLink } from "@kira-joo/frontend-toolkit-tailwind/primitives";
import { Pencil } from "lucide-react";
import { CustomPermission } from "src/common/authorization/authorization-registry";
import { AppRoute } from "src/common/routes/app-route";
import { usePermission } from "src/features/auth/use-permission";

/** "Edit order" on the order detail: opens the editor page. Hidden without Order.edit — the API refuses regardless. */
export function EditOrderLink({ orderId }: { orderId: string }) {
  const can = usePermission();
  if (!can(CustomPermission.ORDER_EDIT)) return null;
  return (
    <ButtonLink href={AppRoute.ORDER_EDIT(orderId)} variant="outline" leftIcon={Pencil} className="min-h-11">
      Edit order
    </ButtonLink>
  );
}
