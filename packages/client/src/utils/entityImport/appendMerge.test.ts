import { EntityEnums } from "@inkvisitor/shared/enums";
import { IEntity, IProp } from "@inkvisitor/shared/types";
import { CEmptyProtocol, CMetaProp, CReference } from "constructors";
import {
  appendChanges,
  applyConflictChoice,
  describeSkips,
  keepStoredIds,
  mergeIntoStored,
  pairWarnings,
  sameEntityBy,
  storedFields,
} from "./appendMerge";

const concept = (overrides: Partial<IEntity> = {}): IEntity => ({
  id: "augustine",
  class: EntityEnums.Class.Person,
  labels: ["Augustine"],
  detail: "",
  language: EntityEnums.Language.Latin,
  status: EntityEnums.Status.Approved,
  notes: [],
  data: {},
  props: [],
  references: [],
  isTemplate: false,
  ...overrides,
});

const value = (id: string, label: string) =>
  ({ id, class: EntityEnums.Class.Value, labels: [label] }) as IEntity;

const prop = (type: string, valueId: string, children: IProp[] = []): IProp => ({
  ...CMetaProp({ typeEntityId: type, valueEntityId: valueId }),
  children,
});

const entities = new Map(
  [value("v-354", "354"), value("v-354-copy", "354"), value("v-430", "430")].map((entity) => [
    entity.id,
    entity,
  ])
);
const same = sameEntityBy((entityId) => entities.get(entityId));

describe("pairWarnings", () => {
  it("warns of an added metaprop or reference beside a stored one with another value", () => {
    const stored = concept({
      props: [prop("born", "v-354", [prop("place", "thagaste")])],
      references: [CReference("book", "p1")],
    });
    const { entity } = mergeIntoStored(
      stored,
      concept({
        props: [
          prop("born", "v-430"),
          prop("born", "v-354-copy", [prop("place", "hippo"), prop("note", "x")]),
          prop("died", "v-430"),
        ],
        references: [CReference("book", "p2"), CReference("letter", "p1")],
      }),
      same,
      {}
    );

    expect(
      pairWarnings(stored, entity, same).map((warning) => [
        warning.kind,
        warning.parentTypeIds,
        warning.keyId,
        warning.storedValueIds,
        warning.addedValueId,
      ])
    ).toEqual([
      ["prop", ["born"], "place", ["thagaste"], "hippo"],
      ["prop", [], "born", ["v-354"], "v-430"],
      ["reference", [], "book", ["p1"], "p2"],
    ]);
  });

  it("compares a metaprop only with the stored metaprops on its own level", () => {
    const stored = concept({ props: [prop("trait", "pious", [prop("colour", "red")])] });
    const { entity } = mergeIntoStored(
      stored,
      concept({ props: [prop("trait", "devout", [prop("colour", "blue")])] }),
      same,
      {}
    );

    expect(pairWarnings(stored, entity, same).map((warning) => warning.keyId)).toEqual([
      "trait",
    ]);
  });
});

describe("mergeIntoStored", () => {
  it("appends what is missing and counts what is stored already", () => {
    const stored = concept({
      labels: ["Augustine", "Augustinus"],
      notes: ["bishop"],
      props: [prop("born", "v-354")],
      references: [CReference("book", "p1")],
    });
    const imported = concept({
      labels: ["Augustine", "Aurelius Augustinus"],
      notes: ["bishop", "of Hippo"],
      detail: "Church father",
      props: [prop("born", "v-354-copy"), prop("died", "v-430")],
      references: [CReference("book", "p1"), CReference("book", "p2")],
    });

    const { entity, conflicts, skipped } = mergeIntoStored(stored, imported, same, {
      language: true,
    });

    expect(entity.labels).toEqual(["Augustine", "Augustinus", "Aurelius Augustinus"]);
    expect(entity.notes).toEqual(["bishop", "of Hippo"]);
    expect(entity.detail).toBe("Church father");
    // the Value "354" is the same text under another id
    expect(entity.props.map((item) => item.value.entityId)).toEqual(["v-354", "v-430"]);
    expect(entity.references.map((item) => item.value)).toEqual(["p1", "p2"]);
    expect(conflicts).toEqual([]);
    // language: both Latin
    expect(describeSkips(skipped)).toBe("1 label, 1 note, 1 field, 1 metaprop, 1 reference");
  });

  it("adds no empty protocol to a territory stored without one", () => {
    const territory = (data: object) => concept({ class: EntityEnums.Class.Territory, data });
    const stored = territory({ parent: { territoryId: "T0", order: 1 } });
    const imported = territory({
      parent: { territoryId: "T0", order: EntityEnums.Order.Last },
      protocol: CEmptyProtocol(),
    });

    const { entity } = mergeIntoStored(stored, imported, same, {});
    expect(entity.data).toEqual(stored.data);
    expect(appendChanges(stored, entity)).toEqual({});
  });

  it("adds a subproperty to a stored property", () => {
    const stored = concept({ props: [prop("born", "v-354", [prop("place", "thagaste")])] });
    const imported = concept({
      props: [prop("born", "v-354", [prop("place", "thagaste", [prop("source", "confessions")])])],
    });

    const { entity, skipped } = mergeIntoStored(stored, imported, same, {});

    expect(entity.props).toHaveLength(1);
    expect(entity.props[0].id).toBe(stored.props[0].id);
    expect(entity.props[0].children[0].children.map((child) => child.type.entityId)).toEqual([
      "source",
    ]);
    expect(skipped.props).toBe(2);
  });

  it("raises one conflict per stored metaprop on the modifiers the input sets differently", () => {
    const { Certain, Possible } = EntityEnums.Certainty;
    const storedChild = { ...prop("place", "thagaste"), certainty: Possible };
    const storedProp = { ...prop("born", "v-354", [storedChild]), certainty: Possible };
    const stored = concept({ props: [storedProp] });
    const imported = concept({
      props: [
        {
          ...prop("born", "v-354", [{ ...prop("place", "thagaste"), certainty: Certain }]),
          certainty: Certain,
          elvl: EntityEnums.Elvl.Textual,
        },
      ],
    });
    // the input sets the parent's certainty and elvl, and the child's
    // certainty and type elvl; the child's type elvl is the stored one
    const raw = [
      {
        type: "born",
        value: "v-354",
        certainty: Certain,
        elvl: EntityEnums.Elvl.Textual,
        children: [
          { type: { entityId: "place", elvl: "1" }, value: "thagaste", certainty: Certain },
        ],
      },
    ];

    const { entity, conflicts } = mergeIntoStored(stored, imported, same, { props: raw });

    expect(
      conflicts.map((conflict) => [conflict.path, conflict.storedValue, conflict.importedValue])
    ).toEqual([
      [
        `props#${storedProp.id}`,
        { elvl: storedProp.elvl, certainty: Possible },
        { elvl: EntityEnums.Elvl.Textual, certainty: Certain },
      ],
      [`props#${storedChild.id}`, { certainty: Possible }, { certainty: Certain }],
    ]);
    // the stored values stay until the user picks the import, which takes all of them
    expect(entity.props[0].certainty).toBe(Possible);
    const picked = applyConflictChoice(entity, conflicts[0], true);
    expect([picked.props[0].elvl, picked.props[0].certainty]).toEqual([
      EntityEnums.Elvl.Textual,
      Certain,
    ]);
    expect(picked.props[0].children[0].certainty).toBe(Possible);

    expect(mergeIntoStored(stored, imported, same, {}).conflicts).toEqual([]);
  });

  it("keeps a metaprop of the same type with another value as a new one", () => {
    const stored = concept({ props: [prop("born", "v-354")] });
    const { entity, conflicts } = mergeIntoStored(
      stored,
      concept({ props: [prop("born", "v-430")] }),
      same,
      {}
    );
    expect(entity.props).toHaveLength(2);
    expect(conflicts).toEqual([]);
  });

  it("fills empty fields and reports different ones as conflicts holding the stored value", () => {
    const stored = concept({
      class: EntityEnums.Class.Concept,
      labels: ["love"],
      detail: "caritas",
      data: { pos: "" },
    });
    const imported = concept({
      class: EntityEnums.Class.Concept,
      labels: ["amor"],
      detail: "eros",
      language: EntityEnums.Language.English,
      data: { pos: EntityEnums.ConceptPartOfSpeech.Noun },
    });

    const { entity, conflicts } = mergeIntoStored(stored, imported, same, { language: true });

    expect(entity.data.pos).toBe(EntityEnums.ConceptPartOfSpeech.Noun);
    expect(entity.detail).toBe("caritas");
    expect(entity.labels).toEqual(["love", "amor"]);
    expect(conflicts.map((conflict) => [conflict.path, conflict.stored, conflict.imported])).toEqual([
      ["labels[0]", "love", "amor"],
      ["detail", "caritas", "eros"],
      ["language", EntityEnums.Language.Latin, EntityEnums.Language.English],
    ]);
  });

  it("keeps the stored status", () => {
    const stored = concept({ status: EntityEnums.Status.Approved });
    const imported = concept({ status: EntityEnums.Status.Pending });

    const { entity, conflicts } = mergeIntoStored(stored, imported, same, {});

    expect(entity.status).toBe(EntityEnums.Status.Approved);
    expect(conflicts).toEqual([]);
  });

  it("ignores a language the input did not set", () => {
    const { conflicts } = mergeIntoStored(
      concept(),
      concept({ language: EntityEnums.Language.English }),
      same,
      {}
    );
    expect(conflicts).toEqual([]);
  });
});

describe("applyConflictChoice", () => {
  it("swaps the main label and keeps the other one as an alternative", () => {
    const conflict = {
      path: "labels[0]",
      label: "main label",
      stored: "love",
      imported: "amor",
      storedValue: "love",
      importedValue: "amor",
      useImported: false,
    };
    const entity = concept({ labels: ["love", "caritas", "amor"] });

    expect(applyConflictChoice(entity, conflict, true).labels).toEqual(["amor", "caritas", "love"]);
    expect(applyConflictChoice(entity, conflict, false).labels).toEqual([
      "love",
      "caritas",
      "amor",
    ]);
    // the label not picked, deleted in Detail, stays deleted
    const deleted = concept({ labels: ["love", "caritas"] });
    expect(applyConflictChoice(deleted, conflict, false).labels).toEqual(["love", "caritas"]);
  });

  it("sets a data field", () => {
    const conflict = {
      path: "data.logicalType",
      label: "logical type",
      stored: "1",
      imported: "2",
      storedValue: "1",
      importedValue: "2",
      useImported: false,
    };
    const entity = concept({ data: { logicalType: "1" } });
    expect(applyConflictChoice(entity, conflict, true).data).toEqual({ logicalType: "2" });
  });

  it("raises a conflict on a stored value of another shape, and writes either side as held", () => {
    const stored = concept({
      data: { url: 3, logicalType: "1", partValueLabel: { old: true } },
    });
    const imported = concept({
      data: { url: "https://example.org", logicalType: ["2"], partValueLabel: "page" },
    });

    const same = sameEntityBy(() => undefined);
    const { entity, conflicts } = mergeIntoStored(stored, imported, same, { logicalType: true });

    // nothing is merged into the stored values
    expect(entity.data).toEqual(stored.data);
    expect(conflicts.map((conflict) => conflict.path)).toEqual([
      "data.url",
      "data.logicalType",
      "data.partValueLabel",
    ]);
    const settled = conflicts.reduce(
      (current, conflict) => applyConflictChoice(current, conflict, true),
      entity
    );
    expect(settled.data).toEqual(imported.data);
    const kept = conflicts.reduce(
      (current, conflict) => applyConflictChoice(current, conflict, false),
      settled
    );
    expect(kept.data).toEqual(stored.data);
  });
});

describe("appendChanges and storedFields", () => {
  it("send only the changed fields, and undo them", () => {
    const stored = concept({ notes: ["bishop"], data: {} });
    const appended = { ...stored, notes: ["bishop", "saint"], data: { logicalType: "1" } };

    const changes = appendChanges(stored, appended);
    expect(changes).toEqual({ notes: ["bishop", "saint"], data: { logicalType: "1" } });
    expect(storedFields(stored, changes)).toEqual({ notes: ["bishop"], data: { logicalType: null } });
  });

  it("sends nothing for fields stored with their keys in another order", () => {
    const stored = concept({ data: { logicalType: "1", pos: "n" } });
    const reordered = { ...stored, data: { pos: "n", logicalType: "1" } };
    expect(appendChanges(stored, reordered)).toEqual({});
  });

  it("sends a status changed in Detail", () => {
    const stored = concept();
    const appended = { ...stored, status: EntityEnums.Status.Pending };
    expect(appendChanges(stored, appended)).toEqual({ status: EntityEnums.Status.Pending });
    expect(storedFields(stored, { status: EntityEnums.Status.Pending })).toEqual({
      status: EntityEnums.Status.Approved,
    });
  });

  it("never send a territory's parent, which would reorder it", () => {
    const stored = concept({
      class: EntityEnums.Class.Territory,
      data: { parent: { territoryId: "T0", order: 3 } },
    });
    const appended = {
      ...stored,
      notes: ["council"],
      data: { parent: { territoryId: "T0", order: EntityEnums.Order.Last } },
    };
    expect(appendChanges(stored, appended)).toEqual({ notes: ["council"] });

    const withData = { ...appended, data: { ...appended.data, validations: [], extra: "x" } };
    expect(appendChanges(stored, withData).data).toEqual({ extra: "x" });
  });
});

describe("a territory's parent", () => {
  const territory = (parentId: string, order: number) =>
    concept({
      id: "council",
      class: EntityEnums.Class.Territory,
      data: { parent: { territoryId: parentId, order } },
    });

  it("is a conflict when the input names another one, and moves only when picked", () => {
    const stored = territory("T0", 3);
    const imported = territory("T5", EntityEnums.Order.Last);

    const { entity, conflicts, skipped } = mergeIntoStored(stored, imported, same, {});
    expect(conflicts).toMatchObject([
      { path: "data.parent.territoryId", label: "parent territory", stored: "T0", imported: "T5" },
    ]);
    expect(skipped.fields).toBe(0);
    expect(appendChanges(stored, entity)).toEqual({});

    // the order among the children is the server's: the territory goes last
    const moved = applyConflictChoice(entity, conflicts[0], true);
    const changes = appendChanges(stored, moved);
    expect(changes).toEqual({
      data: { parent: { territoryId: "T5", order: EntityEnums.Order.Last } },
    });
    expect(storedFields(stored, changes)).toEqual({
      data: { parent: { territoryId: "T0", order: 3 } },
    });
  });

  it("is skipped when the input names the stored one, whatever the order", () => {
    const stored = territory("T0", 3);
    const { conflicts, skipped } = mergeIntoStored(
      stored,
      territory("T0", EntityEnums.Order.Last),
      same,
      {}
    );
    expect(conflicts).toEqual([]);
    expect(skipped.fields).toBe(1);
  });
});

describe("keepStoredIds", () => {
  it("gives matching metaprops their stored ids back", () => {
    const stored = concept({ props: [prop("born", "v-354", [prop("place", "thagaste")])] });
    const reimported = concept({
      props: [prop("born", "v-354", [prop("place", "thagaste")]), prop("died", "v-430")],
    });

    const result = keepStoredIds(stored, reimported);

    expect(result.props[0].id).toBe(stored.props[0].id);
    expect(result.props[0].children[0].id).toBe(stored.props[0].children[0].id);
    expect(result.props[1].id).toBe(reimported.props[1].id);
  });
});
