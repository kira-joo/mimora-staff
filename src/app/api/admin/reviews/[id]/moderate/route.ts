import { createPutRoute } from "../../../../../../server/core/route-factories";
import { MongoIdParamsDto } from "../../../../../../server/catalog/dto/mongo-id-params.dto";
import { ModerateReviewDto } from "../../../../../../server/admin/dto/moderate-review.dto";
import { moderateReview } from "../../../../../../server/admin/reviews/moderate-review";
import { AppPermission } from "../../../../../../common/authorization/authorization-registry";
import { tagsForProductIds } from "../../../../../../server/core/revalidation/catalog-tags";

export const PUT = createPutRoute({
  auth: { permissions: [AppPermission.REVIEW.UPDATE] },
  params: MongoIdParamsDto,
  body: ModerateReviewDto,
  handler: async ({ params, body, user }) => {
    const review = await moderateReview({ reviewId: params.id, status: body.status, staffId: user._id, now: new Date() });
    return review;
  },
  // Declared after the handler so `result` is inferred from its return type.
  revalidateTags: ({ result }) => tagsForProductIds([result.productId]),
});
