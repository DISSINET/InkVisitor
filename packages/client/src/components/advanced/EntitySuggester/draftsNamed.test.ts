import { EntityEnums } from "@inkvisitor/shared/enums";
import { IEntity } from "@inkvisitor/shared/types";
import { draftsNamed } from "./draftsNamed";

const draft = (id: string, entityClass: EntityEnums.Class, ...labels: string[]) =>
  ({ id, class: entityClass, labels }) as IEntity;

describe("draftsNamed", () => {
  const drafts = [
    draft("dog", EntityEnums.Class.Concept, "TEST dog", "TEST Hound"),
    draft("rex", EntityEnums.Class.Person, "TEST Rex"),
    draft("bark", EntityEnums.Class.Action, "TEST bark"),
  ];
  const ids = (found: IEntity[]) => found.map((entity) => entity.id);

  it("finds a draft by any of its labels, ignoring case, or by its id", () => {
    expect(ids(draftsNamed(drafts, "hound", undefined, []))).toEqual(["dog"]);
    expect(ids(draftsNamed(drafts, "test", undefined, []))).toEqual(["dog", "rex", "bark"]);
    expect(ids(draftsNamed(drafts, "rex", undefined, []))).toEqual(["rex"]);
    expect(ids(draftsNamed(drafts, "bark", undefined, []))).toEqual(["bark"]);
  });

  it("keeps to the picked class and leaves out the excluded ones", () => {
    expect(ids(draftsNamed(drafts, "TEST", EntityEnums.Class.Person, []))).toEqual(["rex"]);
    expect(ids(draftsNamed(drafts, "TEST", undefined, [EntityEnums.Class.Action]))).toEqual([
      "dog",
      "rex",
    ]);
  });
});
