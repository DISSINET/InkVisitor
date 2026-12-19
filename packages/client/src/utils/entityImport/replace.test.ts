import { EntityEnums, RelationEnums, UserEnums } from "@inkvisitor/shared/enums";
import { IEntity, IProp, Relation } from "@inkvisitor/shared/types";
import { CMetaProp } from "constructors";
import {
  activeRelationConflicts,
  addStoredRelations,
  appendTargetsOf,
  buildDraftDetail,
  deleteDraftRelation,
  draftFromPlan,
  draftToImportJson,
  ImportDraft,
  storedRelationChanges,
  undoAppend,
  updateDraftEntity,
} from "./draft";
import { rebaseAppend } from "./rebase";
import { isOwnRelation } from "./relations";
import { setReplaceMode } from "./replace";
import { replaceSummary } from "./replaceSummary";
import { validateImport } from "./validateImport";

const { Antonym, Identification, Related, Superclass } = RelationEnums.Type;

const entityOf = (id: string, entityClass = EntityEnums.Class.Concept) =>
  ({ id, class: entityClass, labels: [id], isTemplate: false }) as IEntity;

const prop = (id: string, type: string, value: string, children: IProp[] = []): IProp => ({
  ...CMetaProp({ typeEntityId: type, valueEntityId: value }),
  id,
  children,
});

const relation = (id: string, type: RelationEnums.Type, ...entityIds: string[]) =>
  ({ id, type, entityIds }) as Relation.IRelation;

const storedDog = {
  ...entityOf("dog"),
  labels: ["dog", "hound", "doggy"],
  detail: "",
  language: EntityEnums.Language.English,
  status: EntityEnums.Status.Approved,
  notes: ["old note", "kept note"],
  data: {},
  props: [
    prop("p-red", "color", "red", [prop("p-light", "shade", "light")]),
    prop("p-green", "color", "green"),
    prop("p-big", "size", "big"),
  ],
  references: [
    { id: "ref-wn", resource: "wordnet", value: "v-old" },
    { id: "ref-book", resource: "book", value: "v-page" },
  ],
  updatedAt: "t1",
} as unknown as IEntity;

const known = [
  storedDog,
  ...["color", "red", "green", "blue", "shade", "light", "dark", "size", "big"].map((id) =>
    entityOf(id)
  ),
  ...["animal", "pet", "mammal", "creature", "wolf", "good", "bad", "cat"].map((id) =>
    entityOf(id)
  ),
  entityOf("wordnet", EntityEnums.Class.Resource),
  entityOf("book", EntityEnums.Class.Resource),
  entityOf("v-old", EntityEnums.Class.Value),
  entityOf("v-page", EntityEnums.Class.Value),
];

const contextWith = (entities: IEntity[], relations: Relation.IRelation[]) => ({
  role: UserEnums.Role.Admin,
  defaultLanguage: EntityEnums.Language.English,
  source: {
    getEntities: async (ids: string[]) => entities.filter((entity) => ids.includes(entity.id)),
    getForwardRelations: async (entityId: string, type: RelationEnums.Type) =>
      relations.filter((relation) => relation.type === type && isOwnRelation(relation, entityId)),
  },
});

// the drafts Review opens, with the stored relations of the appended ones loaded
const review = async (
  input: object[],
  relations: Relation.IRelation[] = [],
  entities: IEntity[] = known
): Promise<ImportDraft> => {
  const { errors, plan } = await validateImport(
    JSON.stringify(input),
    contextWith(entities, relations)
  );
  expect(errors).toEqual([]);
  return addStoredRelations(
    draftFromPlan(plan!),
    relations.filter((stored) => stored.entityIds.some((entityId) => entityId in plan!.appends))
  );
};

const dogInput = {
  id: "dog",
  class: "C",
  labels: ["dog", "canine"],
  notes: ["new note", "kept note"],
  props: [
    { type: "color", value: "red", children: [{ type: "shade", value: "dark" }] },
    { type: "color", value: "blue" },
  ],
  references: [
    { resource: "wordnet", value: "v-new" },
    { resource: "book", value: "v-page" },
  ],
};
const newValue = { id: "v-new", class: "V", labels: ["n02084071"] };

const dogOf = (draft: ImportDraft) => draft.entities.find((entity) => entity.id === "dog")!;
const propsOf = (props: IProp[]): string[] =>
  props.flatMap((item) => [
    `${item.type.entityId}=${item.value.entityId}`,
    ...propsOf(item.children).map((child) => `  ${child}`),
  ]);
const FIELDS = ["props", "references", "labels", "notes"] as const;

describe("replace mode", () => {
  it("takes out the stored items the import replaces, and puts them back on append", async () => {
    const draft = await review([dogInput, newValue]);
    const appended = dogOf(draft);

    const replaced = FIELDS.reduce(
      (current, category) => setReplaceMode(current, category, true),
      draft
    );
    const dog = dogOf(replaced);
    // a stored metaprop of a type the import gives goes, on its own level;
    // one the import gives itself stays
    expect(propsOf(dog.props)).toEqual(["color=red", "  shade=dark", "size=big", "color=blue"]);
    expect(dog.references.map((reference) => reference.id)).toEqual([
      "ref-book",
      appended.references[2].id,
    ]);
    expect(dog.labels).toEqual(["dog", "canine"]);
    expect(dog.notes).toEqual(["kept note", "new note"]);
    // Import's check keeps the lists of an appended draft as they are
    const { plan } = await validateImport(JSON.stringify(draftToImportJson(replaced)), {
      ...contextWith(known, []),
      appendTargets: appendTargetsOf(replaced),
      allowAppend: false,
    });
    const written = plan!.entities.find((entity) => entity.id === "dog")!;
    expect(propsOf(written.props)).toEqual(propsOf(dog.props));
    expect(written.labels).toEqual(dog.labels);
    expect(written.notes).toEqual(dog.notes);
    expect(written.references.map((reference) => reference.resource)).toEqual(["book", "wordnet"]);

    const back = FIELDS.reduce(
      (current, category) => setReplaceMode(current, category, false),
      replaced
    );
    expect(dogOf(back)).toEqual(appended);
  });

  it("replaces nothing of a list the import gives no item of", async () => {
    const draft = await review([{ id: "dog", class: "C", labels: ["dog"] }]);
    const replaced = FIELDS.reduce(
      (current, category) => setReplaceMode(current, category, true),
      draft
    );
    expect(dogOf(replaced)).toEqual(dogOf(draft));
  });

  it("keeps an item taken out and then added again in Detail", async () => {
    const draft = setReplaceMode(await review([dogInput, newValue]), "notes", true);
    const readded = updateDraftEntity(draft, "dog", {
      notes: [...dogOf(draft).notes, "old note"],
    });
    // added again, Import keeps it, so the summary drops nothing
    expect(replaceSummary(readded).lines).toEqual([]);
    const synced = setReplaceMode(readded, "labels", true);
    expect(dogOf(synced).notes).toEqual(["kept note", "new note", "old note"]);
  });

  it("lets one entity override the batch, until it matches the batch again", async () => {
    const draft = setReplaceMode(await review([dogInput, newValue]), "props", true);
    const own = setReplaceMode(draft, "props", false, "dog");
    expect(own.replaceModes).toEqual({ batch: ["props"], entities: { dog: { props: false } } });
    expect(propsOf(dogOf(own).props)).toContain("color=green");

    const following = setReplaceMode(own, "props", true, "dog");
    expect(following.replaceModes).toEqual({ batch: ["props"], entities: {} });
    expect(propsOf(dogOf(following).props)).not.toContain("color=green");
  });

  it("drops an entity's own modes when its append is undone", async () => {
    const draft = setReplaceMode(await review([dogInput, newValue]), "notes", true, "dog");
    const undone = undoAppend(draft, {
      entityId: "draft-dog",
      storedId: "dog",
      entity: { ...dogOf(draft), id: "draft-dog" },
      storedLinks: [],
      storedLinkRelationIds: [],
      relations: [],
      entities: [],
      copyIds: [],
      draftIds: [],
      createdIds: [],
    });
    expect(undone.replaceModes).toEqual({ batch: [], entities: {} });
  });

  it("unlinks the entity's own stored relations of a type the import gives it", async () => {
    const stored = [
      relation("s-animal", Superclass, "dog", "animal"),
      relation("s-pet", Superclass, "dog", "pet"),
      relation("s-wolf", Superclass, "wolf", "dog"),
      relation("s-bad", Antonym, "dog", "bad"),
      relation("s-cat", Related, "dog", "cat"),
    ];
    const draft = await review(
      [
        {
          id: "dog",
          class: "C",
          labels: ["dog"],
          relations: [
            { type: "SCL", entityIds: ["mammal"] },
            { type: "SCL", entityIds: ["pet"] },
            { type: "ANT", entityIds: ["good"] },
          ],
        },
      ],
      stored
    );
    expect(storedRelationChanges(draft).deleted).toEqual([]);

    const replaced = setReplaceMode(draft, "relations", true);
    // the superclass the import gives again stays, and so do the relation
    // pointing at the entity and the one of a type the import doesn't give
    expect(storedRelationChanges(replaced).deleted.map((item) => item.id)).toEqual([
      "s-animal",
      "s-bad",
    ]);
    const detail = buildDraftDetail(replaced, "dog", UserEnums.RoleMode.Admin)!;
    const superclasses = detail.relations[Superclass]!;
    expect(superclasses.connections.map((item) => item.entityIds[1])).toEqual(["pet", "mammal"]);
    expect(superclasses.iConnections?.map((item) => item.id)).toEqual(["s-wolf"]);

    expect(replaceSummary(replaced).lines).toEqual([
      { category: "relations", keyId: Superclass, entityCount: 1, removed: 1, added: 1 },
      { category: "relations", keyId: Antonym, entityCount: 1, removed: 1, added: 1 },
    ]);
  });

  it("settles the relation conflicts of an entity that replaces its relations to the import", async () => {
    const person = (id: string) =>
      ({
        ...entityOf(id, EntityEnums.Class.Person),
        detail: "",
        language: EntityEnums.Language.English,
        status: EntityEnums.Status.Approved,
        notes: [],
        data: {},
        references: [],
        props: [],
        updatedAt: "t1",
      }) as unknown as IEntity;
    const storedIde = {
      ...relation("s-ide", Identification, "rex", "fido"),
      certainty: EntityEnums.Certainty.Possible,
    } as Relation.IRelation;
    const draft = await review(
      [
        {
          id: "rex",
          class: "P",
          labels: ["rex"],
          relations: [{ type: "IDE", entityIds: ["fido"], certainty: "1" }],
        },
      ],
      [storedIde],
      [person("rex"), person("fido")]
    );
    expect(activeRelationConflicts(draft, "rex")).toHaveLength(1);

    const replaced = setReplaceMode(draft, "relations", true);
    expect(activeRelationConflicts(replaced, "rex")).toEqual([]);
    expect(storedRelationChanges(replaced).deleted).toEqual([storedIde]);
    const [rex] = draftToImportJson(replaced) as { relations: object[] }[];
    expect(rex.relations).toEqual([
      { type: Identification, entityIds: ["rex", "fido"], certainty: "1" },
    ]);
  });

  it("writes a superclass a stored one implies only once that one goes", async () => {
    const stored = [
      relation("s-mammal", Superclass, "dog", "mammal"),
      relation("s-above", Superclass, "mammal", "animal"),
    ];
    const draft = await review(
      [
        {
          id: "dog",
          class: "C",
          labels: ["dog"],
          relations: [{ type: "SCL", entityIds: ["animal"] }],
        },
      ],
      stored
    );
    const sent = (current: ImportDraft) =>
      (draftToImportJson(current) as { relations: object[] }[])[0].relations;
    // the stored superclass implies it, so the drafts skip it
    expect(sent(draft)).toEqual([]);

    // moving the entity up the tree: replace unlinks the stored superclass
    const replaced = setReplaceMode(draft, "relations", true);
    expect(storedRelationChanges(replaced).deleted.map((item) => item.id)).toEqual(["s-mammal"]);
    expect(sent(replaced)).toEqual([{ type: Superclass, entityIds: ["dog", "animal"] }]);
    // Import's check sees the stored superclass unlinked, so it writes the new one
    const { plan: written } = await validateImport(JSON.stringify(draftToImportJson(replaced)), {
      ...contextWith(known, stored),
      appendTargets: appendTargetsOf(replaced),
      allowAppend: false,
      storedRelationChanges: storedRelationChanges(replaced),
    });
    expect(written!.relations).toMatchObject([{ type: Superclass, entityIds: ["dog", "animal"] }]);

    // unlinking it in Detail does the same
    expect(sent(deleteDraftRelation(draft, "s-mammal"))).toEqual([
      { type: Superclass, entityIds: ["dog", "animal"] },
    ]);
  });

  it("sums up what replace mode does, by type, resource and list", async () => {
    const draft = FIELDS.reduce(
      (current, category) => setReplaceMode(current, category, true),
      await review([dogInput, newValue])
    );
    expect(replaceSummary(draft)).toEqual({
      lines: [
        { category: "props", keyId: "shade", entityCount: 1, removed: 1, added: 1 },
        { category: "props", keyId: "color", entityCount: 1, removed: 1, added: 1 },
        { category: "references", keyId: "wordnet", entityCount: 1, removed: 1, added: 1 },
        { category: "labels", keyId: undefined, entityCount: 1, removed: 2, added: 1 },
        { category: "notes", keyId: undefined, entityCount: 1, removed: 1, added: 1 },
      ],
      otherUnlinks: 0,
      changes: 0,
    });
  });

  it("replaces what the database holds now after a move onto its current version", async () => {
    const draft = setReplaceMode(await review([dogInput, newValue]), "notes", true);
    const readded = updateDraftEntity(draft, "dog", {
      notes: [...dogOf(draft).notes, "old note"],
    });
    const current = {
      ...storedDog,
      notes: [...storedDog.notes, "db note"],
      updatedAt: "t2",
    } as unknown as IEntity;
    const { draft: rebased } = rebaseAppend(readded, "dog", current, [], (id) => id);
    // the note the database gained goes too; the one added again in Detail stays
    expect(dogOf(rebased).notes).toEqual(["old note", "kept note", "new note"]);

    const appending = setReplaceMode(rebased, "notes", false);
    expect(dogOf(appending).notes).toEqual(["old note", "kept note", "db note", "new note"]);
  });
});
