import { EntityEnums } from "@inkvisitor/shared/enums";
import { IEntity } from "@inkvisitor/shared/types";

/**
 * The drafts a suggester offers for the typed text: those with the typed id,
 * or with a label holding it, ignoring case; of the picked class (any when
 * none is given) and of no excluded class.
 */
export const draftsNamed = (
  drafts: IEntity[],
  typed: string,
  entityClass: string | undefined,
  excludedClasses: EntityEnums.Class[]
): IEntity[] => {
  const text = typed.toLowerCase();
  return drafts.filter(
    (entity) =>
      (!entityClass || entity.class === entityClass) &&
      !excludedClasses.includes(entity.class) &&
      (entity.id === typed || entity.labels.some((label) => label.toLowerCase().includes(text)))
  );
};
