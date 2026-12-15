import { UserEnums } from "@inkvisitor/shared/enums";
import { IResponseUser } from "@inkvisitor/shared/types";
import { describe, expect, it } from "vitest";
import { canManageResourceDocument } from "./canManageResourceDocument";

const user = (role: UserEnums.Role, assignedResourceIds: string[] = []) =>
  ({
    role,
    resourceRights: assignedResourceIds.map((id) => ({ resource: { id } })),
  }) as unknown as IResponseUser;

describe("canManageResourceDocument", () => {
  it("lets owners and admins manage any resource's document", () => {
    expect(canManageResourceDocument(user(UserEnums.Role.Owner), "r1")).toBe(true);
    expect(canManageResourceDocument(user(UserEnums.Role.Admin), "r1")).toBe(true);
  });

  it("lets an editor manage only the documents of assigned resources", () => {
    const editor = user(UserEnums.Role.Editor, ["r1"]);
    expect(canManageResourceDocument(editor, "r1")).toBe(true);
    expect(canManageResourceDocument(editor, "r2")).toBe(false);
    expect(canManageResourceDocument(editor, false)).toBe(false);
  });

  it("never lets a viewer manage a document", () => {
    expect(canManageResourceDocument(user(UserEnums.Role.Viewer, ["r1"]), "r1")).toBe(false);
  });
});
