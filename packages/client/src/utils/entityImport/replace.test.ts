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
import { ListMode, ReplaceCategory, setListMode } from "./replace";
import { replaceSummary } from "./replaceSummary";
import { validateImport } from "./validateImport";

const { ActionEventEquivalent, Antonym, Identification, PropertyReciprocal, Related, Superclass } =
  RelationEnums.Type;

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
const KEYED = {
  props: "update",
  references: "update",
  labels: "replace",
  notes: "replace",
} as const;
const ALL_REPLACE = {
  props: "replace",
  references: "replace",
  labels: "replace",
  notes: "replace",
} as const;
const ALL_APPEND = {
  props: "append",
  references: "append",
  labels: "append",
  notes: "append",
} as const;
const setModes = (
  draft: ImportDraft,
  modes: Partial<Record<ReplaceCategory, ListMode>>,
  entityId?: string
) =>
  Object.entries(modes).reduce(
    (current, [category, mode]) =>
      setListMode(current, category as ReplaceCategory, mode, entityId),
    draft
  );

describe("list modes", () => {
  it("takes out the stored items the modes drop, and puts them back on append", async () => {
    const draft = await review([dogInput, newValue]);
    const appended = dogOf(draft);

    const replaced = setModes(draft, KEYED);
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

    expect(dogOf(setModes(replaced, ALL_APPEND))).toEqual(appended);
  });

  it("updates by type or resource, and replaces with only what the JSON gives", async () => {
    const input = {
      id: "dog",
      class: "C",
      labels: ["dog"],
      notes: [],
      props: [{ type: "color", value: "blue" }],
      references: [{ resource: "wordnet", value: "v-new" }],
    };
    const draft = await review([input, newValue]);
    const newReferenceId = dogOf(draft).references[2].id;

    // update: the stored colors and the wordnet reference go, the size and
    // the book stay
    const updated = setModes(draft, { props: "update", references: "update" });
    expect(propsOf(dogOf(updated).props)).toEqual(["size=big", "color=blue"]);
    expect(dogOf(updated).references.map((reference) => reference.id)).toEqual([
      "ref-book",
      newReferenceId,
    ]);

    // replace: only what the JSON gives stays, so the empty notes and the
    // labels without an alternative one empty those lists
    const replaced = setModes(updated, ALL_REPLACE);
    const dog = dogOf(replaced);
    expect(propsOf(dog.props)).toEqual(["color=blue"]);
    expect(dog.references.map((reference) => reference.id)).toEqual([newReferenceId]);
    expect(dog.labels).toEqual(["dog"]);
    expect(dog.notes).toEqual([]);
    expect(replaceSummary(replaced).lines).toEqual([
      { mode: "replace", category: "props", keyId: "color", entityCount: 1, removed: 2, added: 1 },
      { mode: "replace", category: "props", keyId: "size", entityCount: 1, removed: 1, added: 0 },
      {
        mode: "replace",
        category: "references",
        keyId: "wordnet",
        entityCount: 1,
        removed: 1,
        added: 1,
      },
      {
        mode: "replace",
        category: "references",
        keyId: "book",
        entityCount: 1,
        removed: 1,
        added: 0,
      },
      {
        mode: "replace",
        category: "labels",
        keyId: undefined,
        entityCount: 1,
        removed: 2,
        added: 0,
      },
      {
        mode: "replace",
        category: "notes",
        keyId: undefined,
        entityCount: 1,
        removed: 2,
        added: 0,
      },
    ]);

    // back to update, what only replace drops returns to its stored place
    const back = dogOf(setModes(replaced, { props: "update", references: "update" }));
    expect(propsOf(back.props)).toEqual(["size=big", "color=blue"]);
    expect(back.references.map((reference) => reference.id)).toEqual(["ref-book", newReferenceId]);
  });

  it("keeps a list the JSON leaves out, even under replace", async () => {
    const draft = await review([{ id: "dog", class: "C", labels: ["dog", "hound", "doggy"] }]);
    expect(dogOf(setModes(draft, ALL_REPLACE))).toEqual(dogOf(draft));
  });

  it("keeps a stored item the JSON gives again with a Value Import doesn't create", async () => {
    const value = (id: string, label: string) =>
      ({ ...entityOf(id, EntityEnums.Class.Value), labels: [label] }) as IEntity;
    const storedOwl = {
      ...storedDog,
      id: "owl",
      labels: ["owl"],
      props: [prop("p-weight", "size", "v-heavy")],
      references: [{ id: "ref-owl", resource: "book", value: "v-p5" }],
    } as unknown as IEntity;
    const stored = [
      ...known,
      storedOwl,
      value("v-heavy", "heavy"),
      value("v-heavy-other", "heavy"),
      value("v-p5", "p. 5"),
    ];
    // a stored Value of another id gets a copy, and a new one is in the batch;
    // the merge finds both items stored, so Import creates neither Value
    const input = [
      {
        id: "owl",
        class: "C",
        labels: ["owl"],
        props: [{ type: "size", value: "v-heavy-other" }],
        references: [{ resource: "book", value: "v-p5-new" }],
      },
      { id: "v-p5-new", class: "V", labels: ["p. 5"] },
    ];
    const draft = await review(input, [], stored);
    for (const mode of ["update", "replace"] as const) {
      const owl = setModes(draft, { props: mode, references: mode }).entities.find(
        (entity) => entity.id === "owl"
      )!;
      expect(owl.props.map((item) => item.id)).toEqual(["p-weight"]);
      expect(owl.references.map((reference) => reference.id)).toEqual(["ref-owl"]);
    }
  });

  it("counts an empty list of the drafts as left out", async () => {
    const input = [{ id: "dog", class: "C", labels: ["dog"], notes: [], props: [] }];
    const omitted = async (fromDrafts: boolean) =>
      (await validateImport(JSON.stringify(input), { ...contextWith(known, []), fromDrafts })).plan!
        .appends.dog.omittedLists;
    // the drafts hold every list, so only a list with an item counts as given
    expect(await omitted(true)).toEqual(["relations", "props", "references", "labels", "notes"]);
    expect(await omitted(false)).toEqual(["relations", "references"]);
  });

  it("keeps an item taken out and then added again in Detail", async () => {
    const draft = setListMode(await review([dogInput, newValue]), "notes", "replace");
    const readded = updateDraftEntity(draft, "dog", {
      notes: [...dogOf(draft).notes, "old note"],
    });
    // added again, Import keeps it, so the summary drops nothing
    expect(replaceSummary(readded).lines).toEqual([]);
    const synced = setListMode(readded, "labels", "replace");
    expect(dogOf(synced).notes).toEqual(["kept note", "new note", "old note"]);
  });

  it("lets one entity override the batch, until it matches the batch again", async () => {
    const draft = setListMode(await review([dogInput, newValue]), "props", "update");
    const own = setListMode(draft, "props", "append", "dog");
    expect(own.replaceModes).toEqual({
      batch: { props: "update" },
      entities: { dog: { props: "append" } },
    });
    expect(propsOf(dogOf(own).props)).toContain("color=green");

    const following = setListMode(own, "props", "update", "dog");
    expect(following.replaceModes).toEqual({ batch: { props: "update" }, entities: {} });
    expect(propsOf(dogOf(following).props)).not.toContain("color=green");
  });

  it("drops an entity's own modes when its append is undone", async () => {
    const draft = setListMode(await review([dogInput, newValue]), "notes", "replace", "dog");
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
    expect(undone.replaceModes).toEqual({ batch: {}, entities: {} });
  });

  describe("relations", () => {
    const stored = [
      relation("s-animal", Superclass, "dog", "animal"),
      relation("s-pet", Superclass, "dog", "pet"),
      relation("s-wolf", Superclass, "wolf", "dog"),
      relation("s-bad", Antonym, "dog", "bad"),
      relation("s-cat", Related, "dog", "cat"),
    ];
    const dogWith = (relations?: object[]) => ({
      id: "dog",
      class: "C",
      labels: ["dog"],
      ...(relations && { relations }),
    });
    const given = [
      { type: "SCL", entityIds: ["mammal"] },
      { type: "SCL", entityIds: ["pet"] },
      { type: "ANT", entityIds: ["good"] },
    ];
    const unlinked = (draft: ImportDraft) =>
      storedRelationChanges(draft).deleted.map((item) => item.id);

    it("unlinks under update the entity's own stored relations of a type the import gives it", async () => {
      const draft = await review([dogWith(given)], stored);
      expect(unlinked(draft)).toEqual([]);

      const updated = setListMode(draft, "relations", "update");
      // the superclass the import gives again stays, and so do the relation
      // pointing at the entity and the one of a type the import doesn't give
      expect(unlinked(updated)).toEqual(["s-animal", "s-bad"]);
      const detail = buildDraftDetail(updated, "dog", UserEnums.RoleMode.Admin)!;
      const superclasses = detail.relations[Superclass]!;
      expect(superclasses.connections.map((item) => item.entityIds[1])).toEqual(["pet", "mammal"]);
      expect(superclasses.iConnections?.map((item) => item.id)).toEqual(["s-wolf"]);

      expect(replaceSummary(updated).lines).toEqual([
        {
          mode: "update",
          category: "relations",
          keyId: Superclass,
          entityCount: 1,
          removed: 1,
          added: 1,
        },
        {
          mode: "update",
          category: "relations",
          keyId: Antonym,
          entityCount: 1,
          removed: 1,
          added: 1,
        },
      ]);
    });

    it("unlinks under replace every own stored relation the import doesn't give", async () => {
      const replaced = setListMode(await review([dogWith(given)], stored), "relations", "replace");
      expect(unlinked(replaced)).toEqual(["s-animal", "s-bad", "s-cat"]);

      // an empty list unlinks them all; a left-out one keeps them
      const emptied = setListMode(await review([dogWith([])], stored), "relations", "replace");
      expect(unlinked(emptied)).toEqual(["s-animal", "s-pet", "s-bad", "s-cat"]);
      const kept = setListMode(await review([dogWith()], stored), "relations", "replace");
      expect(unlinked(kept)).toEqual([]);
    });

    it("keeps the stored relations of an entity whose JSON leaves them out", async () => {
      // a new entity gives the appended one symmetrical relations
      const fox = {
        id: "fox",
        class: "C",
        labels: ["fox"],
        relations: [
          { type: Antonym, entityIds: ["dog"] },
          { type: PropertyReciprocal, entityIds: ["dog"] },
        ],
      };
      const draft = await review(
        [dogWith(), fox],
        [...stored, relation("s-prr", PropertyReciprocal, "dog", "cat")]
      );
      for (const mode of ["update", "replace"] as const) {
        const set = setListMode(draft, "relations", mode);
        expect(unlinked(set)).toEqual([]);
        // the one that takes the place of the stored single relation stays a conflict
        expect(activeRelationConflicts(set, "dog")).toHaveLength(1);
      }
    });
  });

  it("raises no conflict for a single relation a stored one implies", async () => {
    const stored = [
      relation("s-aee", ActionEventEquivalent, "act", "mammal"),
      relation("s-above", Superclass, "mammal", "animal"),
    ];
    const storedAct = {
      ...entityOf("act", EntityEnums.Class.Action),
      detail: "",
      language: EntityEnums.Language.English,
      status: EntityEnums.Status.Approved,
      notes: [],
      data: {},
      references: [],
      props: [],
      updatedAt: "t1",
    } as unknown as IEntity;
    const draft = await review(
      [
        {
          id: "act",
          class: "A",
          labels: ["act"],
          relations: [{ type: ActionEventEquivalent, entityIds: ["animal"] }],
        },
      ],
      stored,
      [storedAct, ...known]
    );
    const sent = (current: ImportDraft) =>
      (draftToImportJson(current) as { relations: object[] }[])[0].relations;
    // the drafts skip it while the stored equivalent implies it, with no conflict
    expect(activeRelationConflicts(draft, "act")).toEqual([]);
    expect(sent(draft)).toEqual([]);

    const updated = setListMode(draft, "relations", "update");
    expect(storedRelationChanges(updated).deleted.map((item) => item.id)).toEqual(["s-aee"]);
    expect(sent(updated)).toEqual([{ type: ActionEventEquivalent, entityIds: ["act", "animal"] }]);
  });

  it("settles the relation conflicts of an entity that updates its relations to the import", async () => {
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

    const updated = setListMode(draft, "relations", "update");
    expect(activeRelationConflicts(updated, "rex")).toEqual([]);
    expect(storedRelationChanges(updated).deleted).toEqual([storedIde]);
    const [rex] = draftToImportJson(updated) as { relations: object[] }[];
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

    // moving the entity up the tree: update unlinks the stored superclass
    const updated = setListMode(draft, "relations", "update");
    expect(storedRelationChanges(updated).deleted.map((item) => item.id)).toEqual(["s-mammal"]);
    expect(sent(updated)).toEqual([{ type: Superclass, entityIds: ["dog", "animal"] }]);
    // Import's check sees the stored superclass unlinked, so it writes the new one
    const { plan: written } = await validateImport(JSON.stringify(draftToImportJson(updated)), {
      ...contextWith(known, stored),
      appendTargets: appendTargetsOf(updated),
      allowAppend: false,
      storedRelationChanges: storedRelationChanges(updated),
    });
    expect(written!.relations).toMatchObject([{ type: Superclass, entityIds: ["dog", "animal"] }]);

    // unlinking it in Detail does the same
    expect(sent(deleteDraftRelation(draft, "s-mammal"))).toEqual([
      { type: Superclass, entityIds: ["dog", "animal"] },
    ]);
  });

  it("sums up what the modes do, by mode, then type, resource and list", async () => {
    const draft = setModes(await review([dogInput, newValue]), KEYED);
    expect(replaceSummary(draft)).toEqual({
      lines: [
        { mode: "update", category: "props", keyId: "shade", entityCount: 1, removed: 1, added: 1 },
        { mode: "update", category: "props", keyId: "color", entityCount: 1, removed: 1, added: 1 },
        {
          mode: "update",
          category: "references",
          keyId: "wordnet",
          entityCount: 1,
          removed: 1,
          added: 1,
        },
        {
          mode: "replace",
          category: "labels",
          keyId: undefined,
          entityCount: 1,
          removed: 2,
          added: 1,
        },
        {
          mode: "replace",
          category: "notes",
          keyId: undefined,
          entityCount: 1,
          removed: 1,
          added: 1,
        },
      ],
      otherUnlinks: 0,
      changes: 0,
    });
  });

  it("replaces what the database holds now after a move onto its current version", async () => {
    const draft = setListMode(await review([dogInput, newValue]), "notes", "replace");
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

    const appending = setListMode(rebased, "notes", "append");
    expect(dogOf(appending).notes).toEqual(["old note", "kept note", "db note", "new note"]);
  });
});
