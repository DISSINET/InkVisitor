import { EntityEnums } from "@inkvisitor/shared/enums";
import { IConcept, ITerritory } from "@inkvisitor/shared/types";
import { normalizeEntities } from "./normalizeEntities";

const options = { defaultLanguage: EntityEnums.Language.English };

const normalizeOne = (item: Record<string, unknown>) => {
  const result = normalizeEntities([item], options);
  return { ...result, entity: result.entities[0]?.entity };
};

const paths = (issues: { path?: string }[]) => issues.map((issue) => issue.path);

describe("normalizeEntities", () => {
  it("fills a minimal concept with the create-modal defaults", () => {
    const { entity, errors, notes } = normalizeOne({ class: "C", labels: ["dog"] });

    expect(errors).toEqual([]);
    expect(notes).toEqual([]);
    expect(entity.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(entity).toMatchObject({
      class: EntityEnums.Class.Concept,
      labels: ["dog"],
      detail: "",
      language: EntityEnums.Language.English,
      status: EntityEnums.Status.Pending,
      notes: [],
      props: [],
      references: [],
      isTemplate: false,
    });
    expect((entity as IConcept).data).toEqual({ pos: EntityEnums.ConceptPartOfSpeech.Empty });
  });

  it("gives an entity without an id, or with an empty one, a new id", () => {
    const { entities, errors } = normalizeEntities(
      [
        { id: "kept-id", class: "C", labels: ["a"] },
        { class: "C", labels: ["b"] },
        { id: "", class: "C", labels: ["c"] },
        { id: null, class: "C", labels: ["d"] },
      ],
      options
    );

    expect(errors).toEqual([]);
    const [kept, ...generated] = entities.map((item) => item.entity.id);
    expect(kept).toBe("kept-id");
    generated.forEach((id) => expect(id).toMatch(/^[0-9a-f-]{36}$/));
    expect(new Set(generated).size).toBe(3);
  });

  it("keeps a provided id and the given fields", () => {
    const { entity, errors } = normalizeOne({
      id: "dog-id",
      class: "C",
      labels: ["dog", "hound"],
      detail: "domestic canine",
      language: "lat",
      status: "1",
      notes: ["from the catalogue"],
      data: { pos: "noun" },
    });

    expect(errors).toEqual([]);
    expect(entity).toMatchObject({
      id: "dog-id",
      labels: ["dog", "hound"],
      detail: "domestic canine",
      language: EntityEnums.Language.Latin,
      status: EntityEnums.Status.Approved,
      notes: ["from the catalogue"],
      data: { pos: EntityEnums.ConceptPartOfSpeech.Noun },
    });
  });

  it("approves a Value by default, as the create modal does", () => {
    expect(normalizeOne({ class: "V", labels: ["12"] }).entity.status).toBe(
      EntityEnums.Status.Approved
    );
  });

  it("rejects unknown fields and hints at the likely one", () => {
    const { errors } = normalizeOne({ class: "C", label: "dog" });
    expect(paths(errors)).toEqual(["label", "labels"]);
    expect(errors[0].message).toContain('"labels"');
  });

  it("ignores server-managed fields with a note", () => {
    const { errors, notes } = normalizeOne({
      class: "C",
      labels: ["dog"],
      createdAt: "2026-01-01",
      updatedAt: "2026-01-02",
    });
    expect(errors).toEqual([]);
    expect(paths(notes)).toEqual(["createdAt", "updatedAt"]);
  });

  it("rejects template fields that carry a value and notes empty ones", () => {
    const rejected = normalizeOne({
      class: "C",
      labels: ["dog"],
      isTemplate: true,
      usedTemplate: "tpl",
    });
    expect(paths(rejected.errors)).toEqual(["isTemplate", "usedTemplate"]);

    const ignored = normalizeOne({
      class: "C",
      labels: ["dog"],
      isTemplate: false,
      usedTemplate: "",
      templateData: {},
    });
    expect(ignored.errors).toEqual([]);
    expect(paths(ignored.notes)).toEqual(["isTemplate", "usedTemplate", "templateData"]);

    // database rows also store "not a template" as 0 or ""
    expect(normalizeOne({ class: "C", labels: ["dog"], isTemplate: 0 }).errors).toEqual([]);
    expect(normalizeOne({ class: "C", labels: ["dog"], isTemplate: "" }).errors).toEqual([]);
  });

  it("keeps a legacy id, the id of the entity in the original data", () => {
    expect(normalizeOne({ class: "C", labels: ["dog"], legacyId: "old-1" }).entity.legacyId).toBe(
      "old-1"
    );
    expect(normalizeOne({ class: "C", labels: ["dog"], legacyId: "" }).entity).not.toHaveProperty(
      "legacyId"
    );
    expect(paths(normalizeOne({ class: "C", labels: ["dog"], legacyId: 7 }).errors)).toEqual([
      "legacyId",
    ]);
  });

  it("leaves statements out with a note, whatever their fields", () => {
    const { entities, errors, notes } = normalizeEntities(
      [
        {
          class: "S",
          labels: [""],
          data: { territory: { territoryId: "T0" }, actions: [] },
          relations: [{ type: "SCL", entityIds: ["x"] }],
        },
        { class: "C", labels: ["dog"] },
      ],
      options
    );
    expect(errors).toEqual([]);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ entityIndex: 1, path: "class" });
    expect(notes[0].message).toContain("not supported yet");
    expect(entities.map((item) => item.index)).toEqual([2]);
  });

  it("rejects unknown classes", () => {
    expect(paths(normalizeOne({ class: "Concept", labels: ["s"] }).errors)).toEqual(["class"]);
    expect(paths(normalizeOne({ labels: ["s"] }).errors)).toEqual(["class"]);
  });

  it("drops a repeated label with a note, as Detail refuses one", () => {
    const { entity, errors, notes } = normalizeOne({
      class: "C",
      labels: ["dog", "hound", " dog ", "hound"],
    });

    expect(errors).toEqual([]);
    expect(entity.labels).toEqual(["dog", "hound"]);
    expect(notes.map((note) => [note.path, note.message])).toEqual([
      ["labels", 'repeated " dog ", "hound" dropped'],
    ]);
  });

  it("checks labels, language, status, notes and id", () => {
    expect(paths(normalizeOne({ class: "C" }).errors)).toEqual(["labels"]);
    expect(paths(normalizeOne({ class: "C", labels: "dog" }).errors)).toEqual(["labels"]);
    expect(paths(normalizeOne({ class: "C", labels: [""] }).errors)).toEqual(["labels"]);
    expect(paths(normalizeOne({ class: "C", labels: ["d"], language: "english" }).errors)).toEqual([
      "language",
    ]);
    expect(paths(normalizeOne({ class: "C", labels: ["d"], status: "approved" }).errors)).toEqual([
      "status",
    ]);
    expect(paths(normalizeOne({ class: "C", labels: ["d"], notes: "n" }).errors)).toEqual(["notes"]);
    expect(paths(normalizeOne({ class: "C", labels: ["d"], id: "has space" }).errors)).toEqual([
      "id",
    ]);
  });

  it("fills metaprops with the Detail defaults and accepts id shorthands", () => {
    const { entity, errors } = normalizeOne({
      class: "C",
      labels: ["dog"],
      props: [
        {
          id: "ignored",
          type: "type-id",
          value: { entityId: "value-id", elvl: "1" },
          children: [{ type: { entityId: "child-type" } }],
        },
      ],
    });

    expect(errors).toEqual([]);
    const prop = entity.props[0];
    expect(prop.id).not.toBe("ignored");
    expect(prop).toMatchObject({
      elvl: EntityEnums.Elvl.Inferential,
      certainty: EntityEnums.Certainty.Empty,
      logic: EntityEnums.Logic.Positive,
      mood: [EntityEnums.Mood.Indication],
      type: { entityId: "type-id", elvl: EntityEnums.Elvl.Inferential },
      value: { entityId: "value-id", elvl: EntityEnums.Elvl.Textual },
    });
    expect(prop.children[0].type.entityId).toBe("child-type");
    expect(prop.children[0].value.entityId).toBe("");
  });

  it("creates a metaprop without a type, as Detail does", () => {
    const { entity, errors, notes } = normalizeOne({
      class: "C",
      labels: ["dog"],
      props: [{ type: "t", children: [{ value: "v" }] }],
    });

    expect(errors).toEqual([]);
    expect(notes).toEqual([]);
    expect(entity.props[0].children[0].type.entityId).toBe("");
  });

  it("reports metaprop problems with their paths", () => {
    const { errors } = normalizeOne({
      class: "C",
      labels: ["dog"],
      props: [
        { value: "v" },
        { type: "t", elvl: "9", color: "red" },
        {
          type: "t",
          children: [{ type: "t", children: [{ type: "t", children: [{ type: "t" }] }] }],
        },
      ],
    });

    expect(paths(errors)).toEqual([
      "props[1].elvl",
      "props[1].color",
      "props[2].children[0].children[0].children",
    ]);
  });

  it("checks references", () => {
    const { entity, errors } = normalizeOne({
      class: "C",
      labels: ["dog"],
      references: [{ resource: "r-id", value: "v-id" }, { resource: "r-id" }, { value: "v-id" }],
    });

    expect(paths(errors)).toEqual(["references[2].resource"]);
    expect(entity.references[0]).toMatchObject({ resource: "r-id", value: "v-id" });
    expect(entity.references[1]).toMatchObject({ resource: "r-id", value: "" });
  });

  it("gives the actant classes but Value a definite logical type unless the input sets one", () => {
    for (const entityClass of ["P", "B", "E", "G", "L", "O"]) {
      expect(normalizeOne({ class: entityClass, labels: ["d"] }).entity.data).toEqual({
        logicalType: EntityEnums.LogicalType.Definite,
      });
    }
    expect(normalizeOne({ class: "V", labels: ["d"] }).entity.data).toEqual({});
    expect(
      normalizeOne({ class: "V", labels: ["d"], data: { logicalType: "2" } }).entity.data
    ).toEqual({ logicalType: EntityEnums.LogicalType.Indefinite });
    expect(
      normalizeOne({ class: "G", labels: ["d"], data: { logicalType: "4" } }).entity.data
    ).toEqual({ logicalType: EntityEnums.LogicalType.Generic });
  });

  it("checks class data", () => {
    expect(paths(normalizeOne({ class: "C", labels: ["d"], data: { pos: "x" } }).errors)).toEqual([
      "data.pos",
    ]);
    expect(
      paths(normalizeOne({ class: "P", labels: ["d"], data: { logicalType: "9", pos: "noun" } }).errors)
    ).toEqual(["data.logicalType", "data.pos"]);
    expect(
      paths(normalizeOne({ class: "R", labels: ["d"], data: { url: "u", documentId: "doc" } }).errors)
    ).toEqual(["data.documentId"]);

    const action = normalizeOne({
      class: "A",
      labels: ["hit"],
      data: { valencies: { s: "someone" }, entities: { a1: ["P", "*"] } },
    });
    expect(action.errors).toEqual([]);
    expect(action.entity.data).toEqual({
      pos: EntityEnums.ActionPartOfSpeech.Verb,
      valencies: { s: "someone", a1: "", a2: "" },
      entities: { a1: ["P", "*"] },
    });
    expect(
      paths(normalizeOne({ class: "A", labels: ["hit"], data: { entities: { a1: ["Q"] } } }).errors)
    ).toEqual(["data.entities.a1"]);
  });

  it("requires a parent for territories and ignores their order", () => {
    const { entity, errors, notes } = normalizeOne({
      class: "T",
      labels: ["Manuscript A"],
      data: { parent: { territoryId: "catalogue", order: 3 }, protocol: { project: "P1" } },
    });

    expect(errors).toEqual([]);
    expect(paths(notes)).toEqual(["data.parent.order"]);
    const territory = entity as ITerritory;
    expect(territory.data.parent).toEqual({
      territoryId: "catalogue",
      order: EntityEnums.Order.Last,
    });
    expect(territory.data.protocol).toMatchObject({ project: "P1", guidelines: [] });

    expect(paths(normalizeOne({ class: "T", labels: ["T"] }).errors)).toEqual(["data.parent"]);
    // Detail shows validation rules in the JSON of a territory; the import
    // leaves them out
    const withRules = normalizeOne({
      class: "T",
      labels: ["T"],
      data: { parent: { territoryId: "p" }, validations: [{}] },
    });
    expect(withRules.errors).toEqual([]);
    expect(paths(withRules.notes)).toEqual(["data.validations"]);
  });

  it("rejects a relations field that is not a list", () => {
    expect(paths(normalizeOne({ class: "C", labels: ["d"], relations: {} }).errors)).toEqual([
      "relations",
    ]);
  });

  it("drops the fields the Detail view adds to an entity, with one note", () => {
    const { errors, notes } = normalizeOne({
      class: "C",
      labels: ["dog"],
      usedInStatements: [],
      warnings: [],
      entities: {},
      right: "write",
    });

    expect(errors).toEqual([]);
    expect(notes.map((note) => note.path)).toEqual(["usedInStatements, warnings, entities, right"]);
  });
});
