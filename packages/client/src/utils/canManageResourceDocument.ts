import { UserEnums } from "@inkvisitor/shared/enums";
import { IResponseUser } from "@inkvisitor/shared/types";

/**
 * Whether the user may edit, annotate or create the document of a resource.
 * Owners and admins manage every document; an editor only those of the
 * resources assigned to them in Manage Users.
 */
export const canManageResourceDocument = (
  user: IResponseUser | undefined,
  resourceId: string | false,
): boolean => {
  if (user?.role === UserEnums.Role.Owner || user?.role === UserEnums.Role.Admin) {
    return true;
  }
  if (user?.role !== UserEnums.Role.Editor || !resourceId) {
    return false;
  }
  return user.resourceRights?.some((right) => right.resource.id === resourceId) ?? false;
};
