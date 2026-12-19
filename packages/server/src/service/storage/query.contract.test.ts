import { EntityEnums } from "@inkvisitor/shared/enums";
import { InternalServerError } from "@inkvisitor/shared/types/errors";
import { Explore, Query } from "@inkvisitor/shared/types/query";
import { AnchorsNode } from "@models/document/anchors";
import { getSubordinateEntityIds } from "@models/relation/functions";
import { filterEntityIdsByRowLabelFilter } from "@service/query/explore-label-filter";
import { getNodeExpansionIds } from "@service/query/node-expansion";
import { Conn, ExploreResolvers, Row, storage } from "@service/storage";
import { closeTestDb, openTestDb } from "../../test/db";

/**
 * Behaviour of entity search, the label lookups and the explore evaluator,
 * the same file on both backends: `pnpm test` runs it on RethinkDB and
 * `pnpm test:contract:pg` on PostgreSQL. Every expectation is a literal id
 * list read off the fixture below, so a failure on RethinkDB is a wrong
 * expectation. isolate.ts empties the tables before this file.
 */
let conn: Conn;
beforeAll(async () => {
  conn = await openTestDb();
});
afterAll(async () => {
  await closeTestDb(conn);
});

const itPg = storage.kind === "postgres" ? it : it.skip;

const C = EntityEnums.Class;
const sorted = (list: string[]) => [...list].sort();
const ids = (rows: { id: string }[]) => sorted(rows.map((r) => r.id));

// the shapes the queries read; every other field is irrelevant to storage
const prop = (valueId: string, typeId: string, children: Row[] = []): Row => ({
  id: `p-${valueId}-${typeId}`,
  value: { entityId: valueId },
  type: { entityId: typeId },
  children,
});
const actant = (entityId: string, position: EntityEnums.Position, extra: Row = {}): Row => ({
  id: `a-${entityId}-${position}`,
  entityId,
  position,
  props: [],
  classifications: [],
  identifications: [],
  ...extra,
});
const entity = (id: string, cls: EntityEnums.Class, labels: string[] | undefined, extra: Row = {}): Row => ({
  id,
  class: cls,
  status: "0",
  ...(labels ? { labels } : {}),
  ...extra,
});

/** every entity of the fixture, so a filterless search can be pinned */
const ALL = ["a-1", "c-1", "c-2", "c-3", "c-4", "l-1", "p-1", "p-2", "r-1", "r-2", "s-1", "s-2", "s-3", "t-child", "t-root"];

beforeAll(async () => {
  await storage.entities.insert(conn, [
    // the root territory of a real database stores references as ""
    entity("t-root", C.Territory, ["Root territory"], { data: { parent: false }, references: "" }),
    entity("t-child", C.Territory, ["Child territory"], { data: { parent: { territoryId: "t-root", order: 0 } } }),
    entity("c-1", C.Concept, ["Étoile bleue"], {
      language: "eng",
      data: { pos: "noun" },
      props: [prop("c-3", "c-2", [prop("x-1", "c-4")])],
      references: [
        { id: "ref-1", resource: "r-1", value: "c-3" },
        { id: "ref-2", resource: "", value: "" },
      ],
    }),
    entity("c-2", C.Concept, ["Blue star"], { usedTemplate: "tpl-1", data: { pos: "" } }),
    entity("c-3", C.Concept, ["star-shaped object"], { status: "1", data: { pos: "adj" } }),
    entity("c-4", C.Concept, ["Object"], { isTemplate: true }),
    entity("a-1", C.Action, ["shine"], { data: { pos: "verb" } }),
    entity("p-1", C.Person, ["Anna Nováková"], { data: { logicalType: "1" } }),
    entity("p-2", C.Person, undefined),
    // a prop typed but never given a value keeps entityId ""
    entity("l-1", C.Location, ["Prague (city)"], { props: [prop("", "c-2")] }),
    entity("r-1", C.Resource, ["Book one"], { data: { documentId: "d-1" } }),
    entity("r-2", C.Resource, ["Book two"], { data: {} }),
    // statements carry props and references arrays like every real one; the
    // ReQL collectors read those two fields without a guard
    entity("s-1", C.Statement, [""], {
      props: [],
      references: [{ id: "ref-s1", resource: "r-1", value: "" }],
      data: {
        text: "",
        territory: { territoryId: "t-root", order: 1 },
        tags: ["c-1"],
        actions: [{ id: "act-1", actionId: "a-1", props: [prop("x-3", "c-4")] }],
        actants: [
          actant("p-1", EntityEnums.Position.Subject, {
            classifications: [{ id: "cl-1", entityId: "c-2" }],
            identifications: [{ id: "id-1", entityId: "c-3" }],
          }),
          actant("l-1", EntityEnums.Position.Actant1, {
            props: [prop("c-3", "c-2", [prop("c-4", "x-2", [prop("x-5", "x-4")])])],
          }),
          actant("p-2", EntityEnums.Position.Actant2),
        ],
      },
    }),
    entity("s-2", C.Statement, [""], {
      props: [],
      references: [],
      data: {
        text: "",
        territory: { territoryId: "t-child", order: 1 },
        tags: [],
        actions: [],
        actants: [actant("p-1", EntityEnums.Position.Actant2)],
      },
    }),
    // a partial legacy document: no actions, no tags, no territory
    entity("s-3", C.Statement, [""], {
      props: [],
      references: [],
      data: {
        text: "",
        territory: null,
        actants: [actant("p-2", EntityEnums.Position.Subject), actant("l-1", EntityEnums.Position.Actant1)],
      },
    }),
  ]);
  await storage.documents.insert(conn, { id: "d-1", title: "Book one", content: "" });
  await storage.relations.insert(conn, [
    { id: "rel-1", type: "SCL", entityIds: ["c-1", "c-2"] },
    { id: "rel-2", type: "SCL", entityIds: ["c-2", "c-3"] },
    { id: "rel-3", type: "SCL", entityIds: ["l-1", "c-3"] },
    { id: "rel-4", type: "SOE", entityIds: ["p-1", "l-1"] },
    { id: "rel-5", type: "HOL", entityIds: ["l-1", "c-4"] },
    { id: "rel-6", type: "CLA", entityIds: ["p-1", "c-2"] },
    { id: "rel-7", type: "CLA", entityIds: ["p-2", "c-3"] },
    { id: "rel-8", type: "SYN", entityIds: ["c-3", "c-4"] },
  ]);
});

describe("entity search", () => {
  const search = async (filters: Parameters<typeof storage.entities.search>[1], seedIds?: string[]) =>
    ids(await storage.entities.search(conn, filters, seedIds ? { seedIds } : undefined));

  it("returns everything without filters and only the seed rows with seedIds", async () => {
    expect(await search({})).toEqual(ALL);
    expect(await search({}, ["c-1", "p-1", "nope"])).toEqual(["c-1", "p-1"]);
    expect(await search({ class: C.Concept }, ["c-1", "p-1"])).toEqual(["c-1"]);
    expect(await search({}, [])).toEqual([]);
  });

  it("applies each scalar filter", async () => {
    expect(await search({ class: C.Concept })).toEqual(["c-1", "c-2", "c-3", "c-4"]);
    expect(await search({ status: "1" as EntityEnums.Status })).toEqual(["c-3"]);
    expect(await search({ usedTemplate: "tpl-1" })).toEqual(["c-2"]);
    expect(await search({ language: "eng" as EntityEnums.Language })).toEqual(["c-1"]);
    expect(await search({ onlyTemplates: true })).toEqual(["c-4"]);
    expect(await search({ excluded: [C.Concept, C.Statement, C.Territory] })).toEqual(["a-1", "l-1", "p-1", "p-2", "r-1", "r-2"]);
    expect(await search({ entityIds: ["c-1", "p-1", "nope"] })).toEqual(["c-1", "p-1"]);
    expect(await search({ entityIds: ["c-1", "p-1"], class: C.Concept })).toEqual(["c-1"]);
    expect(await search({ entityIds: [] })).toEqual([]);
  });

  it("keeps resources with an existing document and entities referencing a resource", async () => {
    expect(await search({ resourceHasDocument: true })).toEqual(["r-1"]);
    // ReQL fails on the string `references` of t-root, so the territories are
    // filtered out before the reference predicate reaches it
    expect(await search({ excluded: [C.Territory], haveReferenceTo: "r-1" })).toEqual(["c-1", "s-1"]);
    expect(await search({ excluded: [C.Territory], haveReferenceTo: "r-2" })).toEqual([]);
    // c-3 is the value side of a reference of c-1, never its resource
    expect(await search({ excluded: [C.Territory], haveReferenceTo: "c-3" })).toEqual([]);
  });

  // RethinkDB raises on t-root's string `references`; PostgreSQL skips the row
  itPg("haveReferenceTo over the whole table skips a string references field", async () => {
    expect(await search({ haveReferenceTo: "r-1" })).toEqual(["c-1", "s-1"]);
  });

  it("matches labels word by word in every wildcard form", async () => {
    expect(await search({ label: "star" })).toEqual(["c-2", "c-3"]);
    expect(await search({ label: "sta" })).toEqual([]);
    expect(await search({ label: "sta*" })).toEqual(["c-2", "c-3"]);
    expect(await search({ label: "*tar" })).toEqual(["c-2", "c-3"]);
    expect(await search({ label: "*ta*" })).toEqual(["c-2", "c-3"]);
    expect(await search({ label: "blue star" })).toEqual(["c-2"]);
    expect(await search({ label: "star object" })).toEqual(["c-3"]);
    expect(await search({ label: "BLUE" })).toEqual(["c-2"]);
    // the words have to come in order, each one whole unless a wildcard opens its side
    expect(await search({ label: "object star" })).toEqual([]);
    expect(await search({ label: "tar object" })).toEqual([]);
    expect(await search({ label: "*tar obj*" })).toEqual(["c-3"]);
    expect(await search({ label: "ETOILE ble*" })).toEqual(["c-1"]);
    expect(await search({ label: "prague (cit*" })).toEqual(["l-1"]);
  });

  it("matches accented and plain spellings both ways", async () => {
    expect(await search({ label: "etoile" })).toEqual(["c-1"]);
    expect(await search({ label: "Étoile" })).toEqual(["c-1"]);
    expect(await search({ label: "novakova" })).toEqual(["p-1"]);
    expect(await search({ label: "Nováková" })).toEqual(["p-1"]);
  });

  it("labelOrId matches the label literally or the id as a prefix", async () => {
    expect(await search({ labelOrId: "c-" })).toEqual(["c-1", "c-2", "c-3", "c-4"]);
    expect(await search({ labelOrId: "C-" })).toEqual([]);
    expect(await search({ labelOrId: "c-1*" })).toEqual(["c-1"]);
    expect(await search({ labelOrId: "(city)" })).toEqual(["l-1"]);
    expect(await search({ labelOrId: "(city" })).toEqual(["l-1"]);
    expect(await search({ labelOrId: "star" })).toEqual(["c-2", "c-3"]);
    // a run of spaces separates two words as one space does
    expect(await search({ labelOrId: "blue  star*" })).toEqual(["c-2"]);
    expect(await search({ label: "blue \t star" })).toEqual(["c-2"]);
  });

  // RethinkDB returns ["p-1"]: its filter skips p-2, which has no `labels`
  itPg("labelOrId matches the id prefix of an entity without labels", async () => {
    expect(await search({ labelOrId: "p-" })).toEqual(["p-1", "p-2"]);
  });

  // a stored document never holds U+0000 on PostgreSQL, so a search drops it too
  itPg("ignores a NUL character in the search input", async () => {
    expect(await search({ label: "st\u0000ar" })).toEqual(["c-2", "c-3"]);
    expect(await search({ labelOrId: "c-1\u0000" })).toEqual(["c-1"]);
  });

  it("idsMatchingLabel keeps the given ids whose label matches; labelsOf returns labels only when present", async () => {
    expect(sorted(await storage.entities.idsMatchingLabel(conn, ["c-2", "c-3", "p-1"], "star", "^", "$"))).toEqual(["c-2", "c-3"]);
    expect(await storage.entities.idsMatchingLabel(conn, ["c-2"], "star", "^", "$")).toEqual(["c-2"]);
    expect(await storage.entities.idsMatchingLabel(conn, ["p-1", "p-2"], "star", "^", "$")).toEqual([]);
    expect(await storage.entities.idsMatchingLabel(conn, [], "star", "^", "$")).toEqual([]);
    const rows = await storage.entities.labelsOf(conn, ["p-1", "p-2", "nope"]);
    expect(rows.sort((a, b) => a.id.localeCompare(b.id))).toEqual([{ id: "p-1", labels: ["Anna Nováková"] }, { id: "p-2" }]);
    expect(await storage.entities.labelsOf(conn, [])).toEqual([]);
  });

  it("searchLabels gives the search's matches as id and labels", async () => {
    const rows = await storage.entities.searchLabels(conn, { class: C.Person });
    expect(rows.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: "p-1", labels: ["Anna Nováková"] },
      { id: "p-2", labels: [] },
    ]);
    expect((await storage.entities.searchLabels(conn, { label: "star" })).map((r) => r.id).sort()).toEqual(
      await search({ label: "star" })
    );
  });

  describe("Czech accents", () => {
    const labels = {
      "d-1": "Evelín Teměř Jr.",
      "d-2": "Karel Čapek",
      "d-3": "Žďár nad Sázavou",
      "d-4": "Příběh ťuhýka",
      "d-5": "ŘÍP",
      "d-6": "Řeč",
    };
    const seeded = Object.keys(labels);

    beforeAll(async () => {
      await storage.entities.insert(
        conn,
        Object.entries(labels).map(([id, label]) => entity(id, C.Concept, [label]))
      );
    });
    afterAll(async () => {
      await storage.entities.deleteMany(conn, seeded);
    });

    it("match accented labels when typing plain letters", async () => {
      expect(await search({ label: "temer" })).toEqual(["d-1"]);
      expect(await search({ label: "evelin temer" })).toEqual(["d-1"]);
      expect(await search({ label: "capek" })).toEqual(["d-2"]);
      expect(await search({ label: "zdar nad sazavou" })).toEqual(["d-3"]);
      expect(await search({ label: "pribeh tuhyka" })).toEqual(["d-4"]);
      expect(await search({ labelOrId: "tem*" })).toEqual(["d-1"]);
    });

    it("match accented capitals when typing plain letters", async () => {
      expect(await search({ label: "rip" })).toEqual(["d-5"]);
    });

    it("count accented letters as part of a word", async () => {
      expect(await search({ label: "tem" }, seeded)).toEqual([]);
      expect(await search({ label: "r" }, seeded)).toEqual([]);
      expect(await search({ label: "ec*" }, seeded)).toEqual([]);
      expect(await search({ label: "*ec" }, seeded)).toEqual(["d-6"]);
      expect(await search({ label: "rec" }, seeded)).toEqual(["d-6"]);
      expect(await search({ label: "karel" }, seeded)).toEqual(["d-2"]);
      expect(await search({ label: "evelin jr" }, seeded)).toEqual(["d-1"]);
    });

    it("still match when typing the accents", async () => {
      expect(await search({ label: "Teměř" })).toEqual(["d-1"]);
      expect(await search({ label: "Čapek" })).toEqual(["d-2"]);
    });

    it("match in the Explorer label filter", async () => {
      const explorerFilter = (label: string) =>
        filterEntityIdsByRowLabelFilter(conn, seeded, { type: Explore.SearchOption.Label, label });
      expect(await explorerFilter("temer")).toEqual(["d-1"]);
      expect(await explorerFilter("zdar")).toEqual(["d-3"]);
      for (const label of ["eme", "*eme", "eme*", "*eme*"]) {
        expect([label, await explorerFilter(label)]).toEqual([label, ["d-1"]]);
      }
    });
  });

  describe("quote marks and apostrophes", () => {
    beforeAll(async () => {
      await storage.entities.insert(conn, [
        entity("q-1", C.Concept, ["heretics\u2019 presence"]),
        entity("q-2", C.Concept, ["\u201EPater noster\u201C prayer"]),
        entity("q-3", C.Concept, ["Confession (oral) d'Arc"]),
      ]);
    });
    afterAll(async () => {
      await storage.entities.deleteMany(conn, ["q-1", "q-2", "q-3"]);
    });

    const explorerFilter = (label: string, useRegex = false) =>
      filterEntityIdsByRowLabelFilter(conn, ["q-1", "q-2", "q-3"], {
        type: Explore.SearchOption.Label,
        label,
        useRegex,
      });

    it("match a typographic apostrophe when typing a straight one", async () => {
      expect(await search({ label: "heretics' presence" })).toEqual(["q-1"]);
      expect(await search({ labelOrId: "heretics' pres*" })).toEqual(["q-1"]);
    });

    it("treat single and double quote marks as interchangeable", async () => {
      for (const label of ['"Pater noster"', "'Pater noster'", "\u00ABPater*"]) {
        expect([label, await search({ label })]).toEqual([label, ["q-2"]]);
      }
      expect(await search({ labelOrId: "'Pater*" })).toEqual(["q-2"]);
    });

    it("match in a query builder node label", async () => {
      const plan = storage.explore.plan(
        { id: "", type: Query.NodeType.E, params: { label: "heretics' pre" }, operator: Query.NodeOperator.And, edges: [] },
        { expand: getNodeExpansionIds, subordinates: getSubordinateEntityIds, territoryPath: () => [] }
      );
      expect(sorted(await plan.run(conn))).toEqual(["q-1"]);
    });

    it("match in the Explorer label filter", async () => {
      expect(await explorerFilter("heretics' pres")).toEqual(["q-1"]);
      expect(await explorerFilter('"Pater noster"')).toEqual(["q-2"]);
      expect(await explorerFilter("d\u2019Arc")).toEqual(["q-3"]);
    });

    it("count quote marks as word breaks", async () => {
      expect(await search({ label: "arc" })).toEqual(["q-3"]);
      expect(await search({ label: "heretics" })).toEqual(["q-1"]);
    });

    it("read regex characters literally in the label search", async () => {
      expect(await search({ label: '"Pater (noster' })).toEqual([]);
      expect(await search({ label: "(oral" })).toEqual(["q-3"]);
      expect(await search({ label: "o.al" })).toEqual([]);
      expect(await search({ label: "heretics\\spresence" })).toEqual([]);
    });

    it("read regex characters literally in the Explorer label filter", async () => {
      expect(await explorerFilter('"Pater (noster')).toEqual([]);
      expect(await explorerFilter("(oral")).toEqual(["q-3"]);
      expect(await explorerFilter("(noster)")).toEqual([]);
      expect(await explorerFilter("o.al")).toEqual([]);
      expect(await explorerFilter("*fession*")).toEqual(["q-3"]);
    });

    it("match parts of words and words in order in the Explorer label filter", async () => {
      expect(await explorerFilter("onfess")).toEqual(["q-3"]);
      expect(await explorerFilter("Confession Arc")).toEqual(["q-3"]);
      expect(await explorerFilter("Arc Confession")).toEqual([]);
    });

    it("keep the regex mode of the Explorer label filter", async () => {
      expect(await explorerFilter("^Conf.*Arc$", true)).toEqual(["q-3"]);
    });
  });
});

/** the fixture's territory lineage, root first (t-grand is added by the last describe block) */
const TERRITORY_PATHS: Record<string, string[]> = { "t-child": ["t-root"], "t-grand": ["t-root", "t-child"] };
const resolvers: ExploreResolvers = {
  expand: getNodeExpansionIds,
  subordinates: getSubordinateEntityIds,
  territoryPath: (id) => TERRITORY_PATHS[id] ?? [],
};
const node = (params: Query.INodeParams, edges: Partial<Query.IEdge>[] = [], operator = Query.NodeOperator.And): Query.INode =>
  ({ id: "", type: Query.NodeType.E, params, operator, edges: edges as Query.IEdge[] });
/** an edge to a target node given as node params (pinned entity, classes, toggles) or as a full node with edges of its own */
const edge = (type: string, target: Query.INodeParams | Query.INode = {}, logic = Query.EdgeLogic.Positive): Partial<Query.IEdge> =>
  ({ id: "", type: type as Query.EdgeType, params: {}, logic, node: "type" in target ? (target as Query.INode) : node(target) });
/** a prop edge whose propPair pins the other half of the matched prop */
const pairedEdge = (type: string, target: Query.INodeParams, propPair: Query.IPropPair, logic = Query.EdgeLogic.Positive): Partial<Query.IEdge> =>
  ({ ...edge(type, target, logic), params: { propPair } });
/** an HP: edge to a type node and a value node, each given as node params or a full node */
const propEdge = (
  type: Query.INodeParams | Query.INode,
  value: Query.INodeParams | Query.INode,
  logic = Query.EdgeLogic.Positive
): Partial<Query.IEdge> => ({
  ...edge("HP:", type, logic),
  valueNode: "type" in value ? (value as Query.INode) : node(value),
});
/** an SP: edge to a type node and a value node, as propEdge */
const statementPropEdge = (
  type: Query.INodeParams | Query.INode,
  value: Query.INodeParams | Query.INode,
  logic = Query.EdgeLogic.Positive
): Partial<Query.IEdge> => ({ ...propEdge(type, value, logic), type: Query.EdgeType["SP:"] });
const explore = async (params: Query.INodeParams, edges: Partial<Query.IEdge>[] = [], operator = Query.NodeOperator.And) =>
  sorted(await storage.explore.plan(node(params, edges, operator), resolvers).run(conn));

describe("explore: relation, prop and reference edges", () => {
  it("R:SCL and I_R:SCL by a pinned target, by target classes, or any", async () => {
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:SCL", { entityId: "c-3" })])).toEqual(["c-2"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("I_R:SCL", { entityId: "c-2" })])).toEqual(["c-3"]);
    expect(await explore({ entityClasses: [C.Location] }, [edge("R:SCL", { entityClasses: [C.Concept] })])).toEqual(["l-1"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:SCL", { entityClasses: [C.Person] })])).toEqual([]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:SCL")])).toEqual(["c-1", "c-2"]);
  });

  it("R:SOE, I_R:SOE, I_R:HOL and I_R:CLA read the relation from the other side", async () => {
    expect(await explore({ entityClasses: [C.Person] }, [edge("R:SOE", { entityId: "l-1" })])).toEqual(["p-1"]);
    expect(await explore({ entityClasses: [C.Location] }, [edge("I_R:SOE", { entityId: "p-1" })])).toEqual(["l-1"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("I_R:HOL", { entityId: "l-1" })])).toEqual(["c-4"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("I_R:CLA", { entityId: "p-1" })])).toEqual(["c-2"]);
  });

  it("R:CLA walks forward only, R: any shared relation", async () => {
    expect(await explore({ entityClasses: [C.Person] }, [edge("R:CLA", { entityId: "c-2" })])).toEqual(["p-1"]);
    // the classified entity sits at entityIds[0]; a target is matched at entityIds[1] only
    expect(await explore({ entityClasses: [C.Person] }, [edge("R:CLA", { entityId: "p-2" })])).toEqual([]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("R:CLA")])).toEqual(["p-1", "p-2"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:", { entityId: "c-3" })])).toEqual(["c-2", "c-3", "c-4"]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("R:")])).toEqual(["p-1", "p-2"]);
  });

  it("EP:T and HP:V read top-level props only", async () => {
    expect(await explore({ entityClasses: [C.Concept] }, [edge("EP:T", { entityId: "c-2" })])).toEqual(["c-1"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("EP:T", { entityId: "c-4" })])).toEqual([]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("EP:T")])).toEqual(["c-1"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("HP:V", { entityId: "c-3" })])).toEqual(["c-1"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("HP:V", { entityId: "x-1" })])).toEqual([]);
  });

  it("a propPair on EP:T, HP:V, I_EP:T and I_HP:V needs both halves on the same top-level prop", async () => {
    const concepts = { entityClasses: [C.Concept] };
    expect(await explore(concepts, [pairedEdge("EP:T", { entityId: "c-2" }, { entityId: "c-3" })])).toEqual(["c-1"]);
    expect(await explore(concepts, [pairedEdge("EP:T", { entityId: "c-2" }, { entityId: "c-4" })])).toEqual([]);
    // c-4 is a SYN equivalent of c-3
    expect(
      await explore(concepts, [pairedEdge("EP:T", { entityId: "c-2" }, { entityId: "c-4", includeEquivalents: true })])
    ).toEqual(["c-1"]);
    expect(await explore(concepts, [pairedEdge("HP:V", { entityId: "c-3" }, { entityId: "c-2" })])).toEqual(["c-1"]);
    expect(await explore(concepts, [pairedEdge("HP:V", { entityId: "c-3" }, { entityId: "c-4" })])).toEqual([]);
    expect(await explore(concepts, [pairedEdge("HP:V", {}, { entityId: "c-2" })])).toEqual(["c-1"]);
    expect(await explore(concepts, [pairedEdge("HP:V", { entityClasses: [C.Concept] }, { entityId: "c-2" })])).toEqual(["c-1"]);
    expect(await explore(concepts, [pairedEdge("HP:V", { entityClasses: [C.Person] }, { entityId: "c-2" })])).toEqual([]);
    // the subprop x-1 / c-4 is not a top-level prop
    expect(await explore(concepts, [pairedEdge("HP:V", {}, { entityId: "c-4" })])).toEqual([]);
    expect(await explore(concepts, [pairedEdge("I_HP:V", { entityId: "c-1" }, { entityId: "c-2" })])).toEqual(["c-3"]);
    expect(await explore(concepts, [pairedEdge("I_HP:V", { entityId: "c-1" }, { entityId: "c-4" })])).toEqual([]);
    expect(await explore(concepts, [pairedEdge("I_EP:T", { entityId: "c-1" }, { entityId: "c-3" })])).toEqual(["c-2"]);
    expect(await explore(concepts, [pairedEdge("I_EP:T", { entityId: "c-1" }, { entityId: "x-1" })])).toEqual([]);
    expect(
      await explore(concepts, [pairedEdge("EP:T", { entityId: "c-2" }, { entityId: "c-3" }, Query.EdgeLogic.Negative)])
    ).toEqual(["c-2", "c-3", "c-4"]);
  });

  it("HP: needs its type node and its value node on the same top-level prop", async () => {
    const concepts = { entityClasses: [C.Concept] };
    expect(await explore(concepts, [propEdge({ entityId: "c-2" }, { entityId: "c-3" })])).toEqual(["c-1"]);
    expect(await explore(concepts, [propEdge({ entityId: "c-2" }, { entityId: "c-4" })])).toEqual([]);
    // c-4 is a SYN equivalent of c-3
    expect(await explore(concepts, [propEdge({ entityId: "c-2" }, { entityId: "c-4", includeEquivalents: true })])).toEqual(["c-1"]);
    expect(await explore(concepts, [propEdge({}, { entityId: "c-3" })])).toEqual(["c-1"]);
    expect(await explore(concepts, [propEdge({ entityId: "c-2" }, {})])).toEqual(["c-1"]);
    expect(await explore(concepts, [propEdge({ entityId: "c-2" }, { entityClasses: [C.Concept] })])).toEqual(["c-1"]);
    expect(await explore(concepts, [propEdge({ entityId: "c-2" }, { entityClasses: [C.Person] })])).toEqual([]);
    // the subprop x-1 / c-4 is not a top-level prop
    expect(await explore(concepts, [propEdge({ entityId: "c-4" }, { entityId: "x-1" })])).toEqual([]);
    // conditions nested under the value node narrow the values: c-3 is the superclass of c-2 only
    const valueUnder = (superclassOf: string) =>
      node({ entityClasses: [C.Concept] }, [edge("I_R:SCL", { entityId: superclassOf })]);
    expect(await explore(concepts, [propEdge({ entityId: "c-2" }, valueUnder("c-2"))])).toEqual(["c-1"]);
    expect(await explore(concepts, [propEdge({ entityId: "c-2" }, valueUnder("c-4"))])).toEqual([]);
    expect(
      await explore(concepts, [propEdge({ entityId: "c-2" }, { entityId: "c-3" }, Query.EdgeLogic.Negative)])
    ).toEqual(["c-2", "c-3", "c-4"]);
  });

  it("HP: with a negated value node needs a prop of the type whose value the node does not match", async () => {
    const concepts = { entityClasses: [C.Concept] };
    const locations = { entityClasses: [C.Location] };
    const notValue = (e: Partial<Query.IEdge>) => ({ ...e, valueLogic: Query.EdgeLogic.Negative });
    // c-1's only c-2 typed prop has the value c-3
    expect(await explore(concepts, [notValue(propEdge({ entityId: "c-2" }, { entityId: "c-3" }))])).toEqual([]);
    expect(await explore(concepts, [notValue(propEdge({ entityId: "c-2" }, { entityId: "c-4" }))])).toEqual(["c-1"]);
    expect(
      await explore(concepts, [notValue(propEdge({ entityId: "c-2" }, { entityClasses: [C.Person] }))])
    ).toEqual(["c-1"]);
    // an empty value node keeps any value, negated only the props with none
    expect(await explore(locations, [propEdge({ entityId: "c-2" }, {})])).toEqual(["l-1"]);
    expect(await explore(concepts, [notValue(propEdge({ entityId: "c-2" }, {}))])).toEqual([]);
    expect(await explore(locations, [notValue(propEdge({ entityId: "c-2" }, {}))])).toEqual(["l-1"]);
    // an empty value is not c-3 either
    expect(await explore(locations, [notValue(propEdge({ entityId: "c-2" }, { entityId: "c-3" }))])).toEqual(["l-1"]);
  });

  it("HR:R and HR:V need a non-empty side without a target and ignore non-array references", async () => {
    expect(await explore({ entityClasses: [C.Concept] }, [edge("HR:R", { entityId: "r-1" })])).toEqual(["c-1"]);
    expect(await explore({ entityClasses: [C.Concept, C.Statement] }, [edge("HR:R")])).toEqual(["c-1", "s-1"]);
    expect(await explore({ entityClasses: [C.Territory] }, [edge("HR:R")])).toEqual([]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("HR:V", { entityId: "c-3" })])).toEqual(["c-1"]);
    expect(await explore({ entityClasses: [C.Statement] }, [edge("HR:V")])).toEqual([]);
  });
});

describe("explore: operators, nesting and target expansion", () => {
  it("AND narrows and a negative edge subtracts", async () => {
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:", { entityId: "c-3" }), edge("I_R:HOL", { entityId: "l-1" })])).toEqual(["c-4"]);
    expect(
      await explore({ entityClasses: [C.Concept] }, [edge("R:", { entityId: "c-3" }), edge("I_R:HOL", { entityId: "l-1" }, Query.EdgeLogic.Negative)])
    ).toEqual(["c-2", "c-3"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:SCL", { entityId: "c-3" }, Query.EdgeLogic.Negative)])).toEqual(["c-1", "c-3", "c-4"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("HR:R", { entityId: "r-2" }), edge("R:", { entityId: "c-3" })])).toEqual([]);
  });

  it("OR unions; a negative edge contributes the base minus its match", async () => {
    expect(
      await explore({ entityClasses: [C.Concept] }, [edge("R:SCL", { entityId: "c-3" }), edge("I_R:HOL", { entityId: "l-1" })], Query.NodeOperator.Or)
    ).toEqual(["c-2", "c-4"]);
    expect(
      await explore(
        { entityClasses: [C.Concept] },
        [edge("R:SCL", { entityId: "c-3" }), edge("EP:T", { entityId: "c-2" }, Query.EdgeLogic.Negative)],
        Query.NodeOperator.Or
      )
    ).toEqual(["c-2", "c-3", "c-4"]);
  });

  it("a child node's edges narrow the child's own entities, the edge then matches the survivors", async () => {
    // pinned: c-3 is a subclass of c-2, not of c-1, and holds no reference
    const hit = node({ entityId: "c-3" }, [edge("I_R:SCL", { entityId: "c-2" })]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:SCL", hit)])).toEqual(["c-2"]);
    const notSubclassOfC1 = node({ entityId: "c-3" }, [edge("I_R:SCL", { entityId: "c-1" })]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:SCL", notSubclassOfC1)])).toEqual([]);
    const miss = node({ entityId: "c-3" }, [edge("HR:R", { entityId: "r-1" })]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:SCL", miss)])).toEqual([]);
    // unpinned, on a relation edge: of the superclasses c-1 and c-2 only c-1 references r-1
    const referencing = node({ entityClasses: [C.Concept] }, [edge("HR:R", { entityId: "r-1" })]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("I_R:SCL", referencing)])).toEqual(["c-2"]);
    // unpinned, on a prop edge: c-1's prop value c-3 is a synonym of c-4
    const synonym = node({}, [edge("R:SYN", { entityId: "c-4" })]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("HP:V", synonym)])).toEqual(["c-1"]);
    const notSynonym = node({}, [edge("R:SYN", { entityId: "c-4" }, Query.EdgeLogic.Negative)]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("HP:V", notSynonym)])).toEqual([]);
    // has relation: any looks for the survivors among the partners, so p-1 does not match
    // itself; a pinned target is matched against the whole relation, the entity included
    const classifiedAsC2 = node({ entityClasses: [C.Person] }, [edge("R:CLA", { entityId: "c-2" })]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("R:", classifiedAsC2)])).toEqual([]);
    expect(await explore({ entityClasses: [C.Location] }, [edge("R:", classifiedAsC2)])).toEqual(["l-1"]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("R:", { entityId: "p-1" })])).toEqual(["p-1"]);
  });

  it("a root without edges returns its base", async () => {
    expect(await explore({ entityClasses: [C.Person] })).toEqual(["p-1", "p-2"]);
    expect(await explore({ entityId: "c-1" })).toEqual(["c-1"]);
    expect(await explore({})).toEqual(ALL);
  });

  it("the label param matches from the start of a word, as the main search box does", async () => {
    expect(await explore({ entityClasses: [C.Concept], label: "star" })).toEqual(["c-2", "c-3"]);
    expect(await explore({ entityClasses: [C.Concept], label: " ETOILE " })).toEqual(["c-1"]);
    expect(await explore({ entityClasses: [C.Concept], label: "sta" })).toEqual(["c-2", "c-3"]);
    expect(await explore({ entityClasses: [C.Concept], label: "blue  sta" })).toEqual(["c-2"]);
    expect(await explore({ entityClasses: [C.Concept], label: "tar" })).toEqual([]);
    expect(await explore({ entityClasses: [C.Concept], label: "*bjec" })).toEqual(["c-3", "c-4"]);
    // regex characters match literally
    expect(await explore({ label: "(city" })).toEqual(["l-1"]);
    expect(await explore({ label: "pr.gue" })).toEqual([]);
    expect(await explore({ label: "c++" })).toEqual([]);
    // nothing left to match once the wildcard markers are stripped
    expect(await explore({ entityClasses: [C.Concept], label: "*" })).toEqual(["c-1", "c-2", "c-3", "c-4"]);
  });

  it("a label on an unpinned target narrows it on every edge type, statuses included", async () => {
    expect(await explore({ entityClasses: [C.Concept] }, [edge("HP:V", { label: "shaped" })])).toEqual(["c-1"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("HP:V", { label: "hape" })])).toEqual([]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("HP:V", { label: "nothing" })])).toEqual([]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:SCL", { label: "star" })])).toEqual(["c-1", "c-2"]);
    const status0 = "0" as EntityEnums.Status;
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:SCL", { label: "star", entityStatuses: [status0] })])).toEqual(["c-1"]);
  });

  it("entityLanguages narrow a node's base and an unpinned target, relation edges included", async () => {
    const eng = "eng" as EntityEnums.Language;
    const ces = "ces" as EntityEnums.Language;
    expect(await explore({ entityClasses: [C.Concept], entityLanguages: [eng] })).toEqual(["c-1"]);
    expect(await explore({ entityClasses: [C.Concept], entityLanguages: [ces] })).toEqual([]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("I_R:SCL", { entityLanguages: [eng] })])).toEqual(["c-2"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:SCL", { entityLanguages: [eng] })])).toEqual([]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("I_HP:V", { entityLanguages: [eng] })])).toEqual(["c-3"]);
  });

  it("entityLogicalTypes and entityPartsOfSpeech narrow a node's base and an unpinned target", async () => {
    const definite = "1" as EntityEnums.LogicalType;
    const noun = "noun" as EntityEnums.ConceptPartOfSpeech;
    const adj = "adj" as EntityEnums.ConceptPartOfSpeech;
    const verb = "verb" as EntityEnums.ActionPartOfSpeech;
    expect(await explore({ entityLogicalTypes: [definite] })).toEqual(["p-1"]);
    expect(await explore({ entityPartsOfSpeech: [noun, verb] })).toEqual(["a-1", "c-1"]);
    expect(await explore({ entityClasses: [C.Concept], entityPartsOfSpeech: [adj] })).toEqual(["c-3"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("I_R:SCL", { entityPartsOfSpeech: [noun] })])).toEqual(["c-2"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("I_R:CLA", { entityLogicalTypes: [definite] })])).toEqual(["c-2"]);
  });

  it("filterIds keeps the listed ids whose entities pass the node filters", async () => {
    const filterIds = async (ids: string[], params: Query.INodeParams) =>
      sorted(await storage.explore.filterIds(conn, ids, params));
    const noun = "noun" as EntityEnums.ConceptPartOfSpeech;
    const verb = "verb" as EntityEnums.ActionPartOfSpeech;
    expect(await filterIds(ALL, { entityPartsOfSpeech: [noun, verb] })).toEqual(["a-1", "c-1"]);
    // the empty part of speech of a concept; classes without the field never match it
    const none = "" as EntityEnums.ConceptPartOfSpeech;
    expect(await filterIds(ALL, { entityPartsOfSpeech: [none] })).toEqual(["c-2"]);
    expect(await filterIds(ALL, { entityStatuses: ["1" as EntityEnums.Status] })).toEqual(["c-3"]);
    expect(await filterIds(ALL, { entityLanguages: ["eng" as EntityEnums.Language] })).toEqual(["c-1"]);
    expect(await filterIds(["c-1", "p-2"], { entityLogicalTypes: ["1" as EntityEnums.LogicalType] })).toEqual([]);
    expect(await filterIds(["c-1", "p-1"], { entityLogicalTypes: ["1" as EntityEnums.LogicalType] })).toEqual(["p-1"]);
    expect(await filterIds([], { entityPartsOfSpeech: [noun] })).toEqual([]);
  });

  // ReQL takes a language or label into the target id set, which R: matches the source entity against
  itPg("the relation edges test a language or label on the partner, never the entity itself", async () => {
    const eng = "eng" as EntityEnums.Language;
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:", { entityLanguages: [eng] })])).toEqual(["c-2"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:", { label: "etoile" })])).toEqual(["c-2"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:SYN", { label: "star" })])).toEqual(["c-4"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:SYN", { label: "(city" })])).toEqual([]);
  });

  // the stats view returns this list unsorted and caps it by position
  it("returns ids in code point order, as ReQL distinct() does", async () => {
    const run = (params: Query.INodeParams, edges: Partial<Query.IEdge>[] = []) =>
      storage.explore.plan(node(params, edges), resolvers).run(conn);
    expect(await run({})).toEqual(ALL);
    expect(await run({}, [edge("R:")])).toEqual(["c-1", "c-2", "c-3", "c-4", "l-1", "p-1", "p-2"]);
  });

  it("expands a pinned target through equivalents and subordinates", async () => {
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:SCL", { entityId: "c-4" })])).toEqual([]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:SCL", { entityId: "c-4", includeEquivalents: true })])).toEqual(["c-2"]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("R:CLA", { entityId: "c-3" })])).toEqual(["p-2"]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("R:CLA", { entityId: "c-3", includeSubordinates: true })])).toEqual(["p-1", "p-2"]);
  });

  it("rejects an unknown edge type when the plan is built", () => {
    expect(() => storage.explore.plan(node({}, [edge("NOPE")]), resolvers)).toThrow(InternalServerError);
    expect(() => storage.explore.plan(node({}, [edge("NOPE")]), resolvers)).toThrow("unknown edge type: NOPE");
  });

  // RethinkDB builds an ordered-relation edge for it: its dispatch reads the relation maps without an own-key check
  itPg("rejects an Object.prototype key as an edge type", () => {
    expect(() => storage.explore.plan(node({}, [edge("hasOwnProperty")]), resolvers)).toThrow(InternalServerError);
  });
});

describe("explore: SE, the entity is the target node itself", () => {
  it("matches by the target's classes, pinned entity or filters, and any entity without them", async () => {
    expect(await explore({}, [edge("SE", { entityClasses: [C.Person] })])).toEqual(["p-1", "p-2"]);
    expect(await explore({}, [edge("SE", { entityId: "c-3" })])).toEqual(["c-3"]);
    expect(await explore({}, [edge("SE", { entityId: "c-3", includeEquivalents: true })])).toEqual(["c-3", "c-4"]);
    expect(await explore({}, [edge("SE", { label: "star" })])).toEqual(["c-2", "c-3"]);
    const status1 = "1" as EntityEnums.Status;
    expect(await explore({}, [edge("SE", { entityClasses: [C.Concept], entityStatuses: [status1] })])).toEqual(["c-3"]);
    expect(await explore({}, [edge("SE")])).toEqual(ALL);
  });

  it("stays within the base of the node it hangs off", async () => {
    expect(await explore({ entityClasses: [C.Concept] }, [edge("SE", { entityClasses: [C.Person] })])).toEqual([]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("SE", { entityId: "p-1" })])).toEqual([]);
    expect(await explore({ entityClasses: [C.Concept, C.Person] }, [edge("SE", { entityClasses: [C.Person] })])).toEqual(["p-1", "p-2"]);
  });

  it("each SE edge of an OR root is a start node with conditions of its own", async () => {
    // every Location, and the Persons classified as c-2
    const classified = node({ entityClasses: [C.Person] }, [edge("R:CLA", { entityId: "c-2" })]);
    expect(
      await explore({}, [edge("SE", { entityClasses: [C.Location] }), edge("SE", classified)], Query.NodeOperator.Or)
    ).toEqual(["l-1", "p-1"]);
    // an entity two start nodes match comes once
    const all = await storage.explore
      .plan(node({}, [edge("SE", { entityClasses: [C.Person] }), edge("SE", classified)], Query.NodeOperator.Or), resolvers)
      .run(conn);
    expect(all).toEqual(["p-1", "p-2"]);
  });

  it("a pinned start node keeps its nested conditions and a negative edge subtracts the target", async () => {
    const c3SubclassOfC2 = node({ entityId: "c-3" }, [edge("I_R:SCL", { entityId: "c-2" })]);
    expect(await explore({}, [edge("SE", c3SubclassOfC2)])).toEqual(["c-3"]);
    const c3SubclassOfC1 = node({ entityId: "c-3" }, [edge("I_R:SCL", { entityId: "c-1" })]);
    expect(await explore({}, [edge("SE", c3SubclassOfC1)])).toEqual([]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("SE", { label: "star" }, Query.EdgeLogic.Negative)])).toEqual(["c-1", "c-4"]);
  });

  it("runs over the survivors of the edge before it and adds to an Or union", async () => {
    // the Concepts with a superclass are c-1 and c-2
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:SCL"), edge("SE", { label: "star" })])).toEqual(["c-2"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:SCL"), edge("SE", { entityId: "c-1" })])).toEqual(["c-1"]);
    expect(
      await explore(
        { entityClasses: [C.Concept] },
        [edge("SE", { label: "star" }, Query.EdgeLogic.Negative), edge("SE", { entityId: "c-3" })],
        Query.NodeOperator.Or
      )
    ).toEqual(["c-1", "c-3", "c-4"]);
    expect(await explore({}, [edge("SE", { entityId: "nope" })])).toEqual([]);
  });

  // the stats view caps the list by position, so start nodes come mixed, as any other result
  it("an Or union comes in code point order whatever the order of its edges", async () => {
    const run = (edges: Partial<Query.IEdge>[]) => storage.explore.plan(node({}, edges, Query.NodeOperator.Or), resolvers).run(conn);
    const persons = edge("SE", { entityClasses: [C.Person] });
    const concepts = edge("SE", { entityClasses: [C.Concept] });
    expect(await run([persons, concepts])).toEqual(["c-1", "c-2", "c-3", "c-4", "p-1", "p-2"]);
    expect(await run([concepts, persons])).toEqual(["c-1", "c-2", "c-3", "c-4", "p-1", "p-2"]);
  });
});

// the dates and users read the audits as the Explorer's created at / updated at / created by /
// updated by / edited by filters do
describe("explore: audit and co-occurrence filters", () => {
  const audit = (id: string, modelId: string, type: string, user: string, date: string): Row => ({
    id,
    modelId,
    type,
    user,
    date: new Date(date),
    auditScope: "entity",
    changes: {},
  });

  beforeAll(async () => {
    await storage.users.insert(conn, ["u-1", "u-2"].map((id) => ({ id, name: id, email: `${id}@x` })));
    await storage.audits.insert(conn, [
      audit("au-1", "c-1", "create", "u-1", "2024-01-01T00:00:00.000Z"),
      audit("au-2", "c-1", "edit", "u-2", "2025-06-01T00:00:00.000Z"),
      audit("au-3", "c-2", "create", "u-2", "2025-01-01T00:00:00.000Z"),
      audit("au-4", "c-3", "create", "u-1", "2024-03-01T00:00:00.000Z"),
      audit("au-5", "c-3", "edit", "u-1", "2024-04-01T00:00:00.000Z"),
      // the last audit for updated at, but neither an update nor an edit by u-2
      audit("au-6", "c-3", "text_edit", "u-2", "2026-01-01T00:00:00.000Z"),
    ]);
  });

  const concepts = (params: Query.INodeParams) => explore({ entityClasses: [C.Concept], ...params });

  it("created at reads the first audit, updated at the last, both ends inclusive", async () => {
    expect(await concepts({ createdAfter: "2024-06-01T00:00:00.000Z" })).toEqual(["c-2"]);
    expect(await concepts({ createdBefore: "2024-06-01T00:00:00.000Z" })).toEqual(["c-1", "c-3"]);
    expect(
      await concepts({ createdAfter: "2024-01-01T00:00:00.000Z", createdBefore: "2024-01-01T00:00:00.000Z" })
    ).toEqual(["c-1"]);
    expect(await concepts({ updatedAfter: "2025-03-01T00:00:00.000Z" })).toEqual(["c-1", "c-3"]);
    expect(await concepts({ updatedBefore: "2025-03-01T00:00:00.000Z" })).toEqual(["c-2"]);
  });

  it("created by, updated by and edited by read the create and edit audits", async () => {
    expect(await concepts({ createdBy: "u-1" })).toEqual(["c-1", "c-3"]);
    expect(await concepts({ updatedBy: "u-2" })).toEqual(["c-1"]);
    expect(await concepts({ updatedBy: "u-1" })).toEqual(["c-3"]);
    expect(await concepts({ editedBy: ["u-2"] })).toEqual(["c-1", "c-2"]);
    expect(await concepts({ editedBy: ["u-1", "u-2"] })).toEqual(["c-1", "c-2", "c-3"]);
    expect(await concepts({ createdBy: "u-1", updatedBy: "u-2" })).toEqual(["c-1"]);
  });

  it("co-occurrence keeps the entities sharing a statement with a listed one, a listed one only with another", async () => {
    expect(await concepts({ coOccurrence: ["p-1"] })).toEqual(["c-1", "c-2", "c-3", "c-4"]);
    expect(await explore({ entityClasses: [C.Person], coOccurrence: ["p-1"] })).toEqual(["p-2"]);
    expect(await explore({ entityClasses: [C.Person], coOccurrence: ["p-1", "p-2"] })).toEqual(["p-1", "p-2"]);
    expect(await explore({ entityClasses: [C.Location], coOccurrence: ["p-2"] })).toEqual(["l-1"]);
    expect(await explore({ coOccurrence: ["t-child"] })).toEqual(["p-1", "s-2"]);
  });

  it("an unpinned target applies them on a statement edge and on a relation edge's partner", async () => {
    expect(await explore({ entityClasses: [C.Concept] }, [edge("HP:V", { createdBy: "u-1" })])).toEqual(["c-1"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("HP:V", { createdBy: "u-2" })])).toEqual([]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:SCL", { createdBy: "u-2" })])).toEqual(["c-1"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:SCL", { editedBy: ["u-1"] })])).toEqual(["c-2"]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("R:CLA", { coOccurrence: ["l-1"] })])).toEqual(["p-1", "p-2"]);
  });
});

describe("explore: statement edges", () => {
  const S = { entityClasses: [C.Statement] };

  it("SP:T and SP:V read action and actant props three levels deep", async () => {
    expect(await explore(S, [edge("SP:T", { entityId: "c-2" })])).toEqual(["s-1"]);
    expect(await explore(S, [edge("SP:T", { entityId: "c-4" })])).toEqual(["s-1"]);
    expect(await explore(S, [edge("SP:T", { entityId: "x-2" })])).toEqual(["s-1"]);
    expect(await explore(S, [edge("SP:T", { entityId: "c-3" })])).toEqual([]);
    expect(await explore(S, [edge("SP:T")])).toEqual(["s-1"]);
    expect(await explore(S, [edge("SP:V", { entityId: "c-3" })])).toEqual(["s-1"]);
    expect(await explore(S, [edge("SP:V", { entityId: "c-4" })])).toEqual(["s-1"]);
    expect(await explore(S, [edge("SP:T", { entityId: "x-4" })])).toEqual(["s-1"]);
    expect(await explore(S, [edge("SP:V", { entityId: "x-5" })])).toEqual(["s-1"]);
  });

  it("I_SP:T, I_SP:V and I_SC emit the actant carrying the prop or classification", async () => {
    expect(await explore({ entityClasses: [C.Location] }, [edge("I_SP:T", { entityId: "c-2" })])).toEqual(["l-1"]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("I_SP:T", { entityId: "c-2" })])).toEqual([]);
    // an action prop belongs to no actant
    expect(await explore({ entityClasses: [C.Location] }, [edge("I_SP:T", { entityId: "c-4" })])).toEqual([]);
    expect(await explore({ entityClasses: [C.Location] }, [edge("I_SP:T")])).toEqual(["l-1"]);
    expect(await explore({ entityClasses: [C.Location] }, [edge("I_SP:V", { entityId: "c-3" })])).toEqual(["l-1"]);
    expect(await explore({ entityClasses: [C.Location] }, [edge("I_SP:V", { entityId: "c-4" })])).toEqual(["l-1"]);
    expect(await explore({ entityClasses: [C.Location] }, [edge("I_SP:T", { entityId: "x-4" })])).toEqual(["l-1"]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("I_SC", { entityId: "c-2" })])).toEqual(["p-1"]);
    // an identification is not a classification
    expect(await explore({ entityClasses: [C.Person] }, [edge("I_SC", { entityId: "c-3" })])).toEqual([]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("I_SC")])).toEqual(["p-1"]);
  });

  it("SP: needs its type node and its value node on the same prop, at any of the three levels", async () => {
    expect(await explore(S, [statementPropEdge({ entityId: "c-2" }, { entityId: "c-3" })])).toEqual(["s-1"]);
    // s-1 has a c-2 typed prop and a c-4 valued prop, but not one prop with both
    expect(await explore(S, [statementPropEdge({ entityId: "c-2" }, { entityId: "c-4" })])).toEqual([]);
    // c-4 is a SYN equivalent of c-3
    expect(
      await explore(S, [statementPropEdge({ entityId: "c-2" }, { entityId: "c-4", includeEquivalents: true })])
    ).toEqual(["s-1"]);
    // a third-level actant prop and an action prop
    expect(await explore(S, [statementPropEdge({ entityId: "x-4" }, { entityId: "x-5" })])).toEqual(["s-1"]);
    expect(await explore(S, [statementPropEdge({ entityId: "c-4" }, { entityId: "x-3" })])).toEqual(["s-1"]);
    expect(await explore(S, [statementPropEdge({}, { entityId: "c-3" })])).toEqual(["s-1"]);
    expect(await explore(S, [statementPropEdge({ entityId: "c-2" }, {})])).toEqual(["s-1"]);
    expect(await explore(S, [statementPropEdge({ entityId: "c-2" }, { entityClasses: [C.Concept] })])).toEqual(["s-1"]);
    expect(await explore(S, [statementPropEdge({ entityId: "c-2" }, { entityClasses: [C.Person] })])).toEqual([]);
    // conditions nested under the value node narrow the values: c-3 is the superclass of c-2 only
    const valueUnder = (superclassOf: string) =>
      node({ entityClasses: [C.Concept] }, [edge("I_R:SCL", { entityId: superclassOf })]);
    expect(await explore(S, [statementPropEdge({ entityId: "c-2" }, valueUnder("c-2"))])).toEqual(["s-1"]);
    expect(await explore(S, [statementPropEdge({ entityId: "c-2" }, valueUnder("c-4"))])).toEqual([]);
    expect(
      await explore(S, [statementPropEdge({ entityId: "c-2" }, { entityId: "c-3" }, Query.EdgeLogic.Negative)])
    ).toEqual(["s-2", "s-3"]);
    // a negated value node: s-1's only c-2 typed prop has the value c-3, and none is empty
    const notValue = (e: Partial<Query.IEdge>) => ({ ...e, valueLogic: Query.EdgeLogic.Negative });
    expect(await explore(S, [notValue(statementPropEdge({ entityId: "c-2" }, { entityId: "c-3" }))])).toEqual([]);
    expect(await explore(S, [notValue(statementPropEdge({ entityId: "c-2" }, { entityId: "c-4" }))])).toEqual(["s-1"]);
    expect(await explore(S, [notValue(statementPropEdge({ entityId: "c-2" }, {}))])).toEqual([]);
  });

  it("a propPair on SP:T, SP:V, I_SP:T and I_SP:V needs both halves on the same prop, at any of the three levels", async () => {
    expect(await explore(S, [pairedEdge("SP:T", { entityId: "c-2" }, { entityId: "c-3" })])).toEqual(["s-1"]);
    // s-1 has a c-2 typed prop and a c-4 valued prop, but not one prop with both
    expect(await explore(S, [pairedEdge("SP:T", { entityId: "c-2" }, { entityId: "c-4" })])).toEqual([]);
    expect(await explore(S, [pairedEdge("SP:T", { entityId: "x-2" }, { entityId: "c-4" })])).toEqual(["s-1"]);
    expect(await explore(S, [pairedEdge("SP:T", { entityId: "c-4" }, { entityId: "x-3" })])).toEqual(["s-1"]);
    expect(await explore(S, [pairedEdge("SP:V", { entityId: "x-5" }, { entityId: "x-4" })])).toEqual(["s-1"]);
    expect(await explore(S, [pairedEdge("SP:V", { entityId: "x-5" }, { entityId: "c-2" })])).toEqual([]);
    expect(await explore(S, [pairedEdge("SP:V", {}, { entityId: "x-4" })])).toEqual(["s-1"]);
    expect(await explore(S, [pairedEdge("SP:V", { entityClasses: [C.Concept] }, { entityId: "c-2" })])).toEqual(["s-1"]);
    expect(await explore(S, [pairedEdge("SP:V", { entityClasses: [C.Person] }, { entityId: "c-2" })])).toEqual([]);

    const L = { entityClasses: [C.Location] };
    expect(await explore(L, [pairedEdge("I_SP:T", { entityId: "c-2" }, { entityId: "c-3" })])).toEqual(["l-1"]);
    expect(await explore(L, [pairedEdge("I_SP:T", { entityId: "c-2" }, { entityId: "c-4" })])).toEqual([]);
    expect(await explore(L, [pairedEdge("I_SP:V", {}, { entityId: "x-2" })])).toEqual(["l-1"]);
    expect(await explore(L, [pairedEdge("I_SP:V", { entityId: "c-4" }, { entityId: "x-2" })])).toEqual(["l-1"]);
    expect(await explore(L, [pairedEdge("I_SP:V", { entityId: "c-4" }, { entityId: "c-2" })])).toEqual([]);
    // an action prop belongs to no actant
    expect(await explore(L, [pairedEdge("I_SP:T", { entityId: "c-4" }, { entityId: "x-3" })])).toEqual([]);
  });

  it("I_IS:S, I_IS:A1 and I_IS:A2 match by target, by class or by presence", async () => {
    expect(await explore(S, [edge("I_IS:S", { entityId: "p-1" })])).toEqual(["s-1"]);
    expect(await explore(S, [edge("I_IS:S", { entityId: "p-2" })])).toEqual(["s-3"]);
    expect(await explore(S, [edge("I_IS:S", { entityClasses: [C.Person] })])).toEqual(["s-1", "s-3"]);
    expect(await explore(S, [edge("I_IS:S", { entityClasses: [C.Location] })])).toEqual([]);
    expect(await explore(S, [edge("I_IS:S")])).toEqual(["s-1", "s-3"]);
    expect(await explore(S, [edge("I_IS:A1", { entityId: "l-1" })])).toEqual(["s-1", "s-3"]);
    expect(await explore(S, [edge("I_IS:A2", { entityId: "p-1" })])).toEqual(["s-2"]);
    expect(await explore(S, [edge("I_IS:A2", { entityId: "p-2" })])).toEqual(["s-1"]);
  });

  it("I_IS: and SUT: are index-backed; without a target they match every statement, resp. every statement with a territory", async () => {
    expect(await explore(S, [edge("I_IS:", { entityId: "c-1" })])).toEqual(["s-1"]);
    expect(await explore(S, [edge("I_IS:", { entityId: "c-2" })])).toEqual(["s-1"]);
    expect(await explore(S, [edge("I_IS:", { entityId: "a-1" })])).toEqual(["s-1"]);
    expect(await explore(S, [edge("I_IS:", { entityId: "t-child" })])).toEqual(["s-2"]);
    // references are in neither statement index
    expect(await explore(S, [edge("I_IS:", { entityId: "r-1" })])).toEqual([]);
    expect(await explore(S, [edge("I_IS:")])).toEqual(["s-1", "s-2", "s-3"]);
    expect(await explore(S, [edge("SUT:", { entityId: "t-root" })])).toEqual(["s-1"]);
    expect(await explore(S, [edge("SUT:", { entityId: "t-child" })])).toEqual(["s-2"]);
    expect(await explore(S, [edge("SUT:")])).toEqual(["s-1", "s-2"]);
  });

  // RethinkDB returns ["s-1"]: its StatementEntities and StatementDataProps index bodies read data.actions and data.tags unguarded, so s-3 is in neither
  itPg("I_IS: finds a statement without actions or tags through the indexes", async () => {
    expect(await explore(S, [edge("I_IS:", { entityId: "p-2" })])).toEqual(["s-1", "s-3"]);
  });

  it("EUT: and IS: emit every entity used in the selected statements", async () => {
    expect(await explore({ entityClasses: [C.Person] }, [edge("EUT:", { entityId: "t-root" })])).toEqual(["p-1", "p-2"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("EUT:", { entityId: "t-root" })])).toEqual(["c-1", "c-2", "c-3", "c-4"]);
    expect(await explore({ entityClasses: [C.Resource, C.Action] }, [edge("EUT:", { entityId: "t-root" })])).toEqual(["a-1", "r-1"]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("EUT:", { entityId: "t-child" })])).toEqual(["p-1"]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("EUT:")])).toEqual(["p-1", "p-2"]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("IS:", { entityId: "s-1" })])).toEqual(["p-1", "p-2"]);
    expect(await explore({ entityClasses: [C.Location] }, [edge("IS:", { entityId: "s-3" })])).toEqual(["l-1"]);
    // a target that is not a statement selects nothing
    expect(await explore({ entityClasses: [C.Person] }, [edge("IS:", { entityId: "c-1" })])).toEqual([]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("IS:")])).toEqual(["p-1", "p-2"]);
  });

  it("IS: reads every reference side present when a legacy reference row lacks one", async () => {
    await storage.entities.insert(
      conn,
      entity("s-legacy", C.Statement, [""], {
        props: [],
        references: [
          { id: "ref-l1", value: "c-4" },
          { id: "ref-l2", resource: "r-2", value: "" },
        ],
        data: { text: "", territory: { territoryId: "t-child", order: 2 }, tags: [], actions: [], actants: [] },
      })
    );
    try {
      expect(await explore({ entityClasses: [C.Concept, C.Resource] }, [edge("IS:", { entityId: "s-legacy" })])).toEqual([
        "c-4",
        "r-2",
      ]);
    } finally {
      await storage.entities.delete(conn, "s-legacy");
    }
  });
});

/**
 * Edges and node params that arrived with 1.6.1. The rows below exist only
 * from here on; every earlier block has run by the time they are inserted.
 */
describe("explore: edges and node params of 1.6.1", () => {
  const S = { entityClasses: [C.Statement] };
  const T = { entityClasses: [C.Territory] };
  const st = (status: string) => status as EntityEnums.Status;

  beforeAll(async () => {
    await storage.entities.insert(conn, [
      entity("c-5", C.Concept, ["Whole"]),
      entity("c-6", C.Concept, ["Part"]),
      entity("c-7", C.Concept, ["Third"]),
      entity("c-8", C.Concept, ["Fourth"]),
      entity("a-2", C.Action, ["walk"]),
      entity("a-3", C.Action, ["run"]),
      entity("p-3", C.Person, ["Karel"]),
      entity("p-4", C.Person, ["Karel Novák"]),
      entity("t-grand", C.Territory, ["Grandchild territory"], { data: { parent: { territoryId: "t-child", order: 0 } } }),
      entity("s-4", C.Statement, [""], {
        props: [],
        references: [],
        data: {
          text: "",
          territory: { territoryId: "t-child", order: 2 },
          tags: [],
          actions: [{ id: "act-4", actionId: "a-2", props: [] }],
          actants: [
            actant("p-3", EntityEnums.Position.Subject),
            actant("c-5", EntityEnums.Position.Actant1, { classifications: [{ id: "cl-4", entityId: "c-6" }] }),
            actant("l-1", EntityEnums.Position.Actant2),
            actant("p-4", EntityEnums.Position.PseudoActant, { identifications: [{ id: "id-4", entityId: "c-7" }] }),
          ],
        },
      }),
      // the editor's unlink button leaves an action with actionId ""
      entity("s-5", C.Statement, [""], {
        props: [],
        references: [],
        data: {
          text: "",
          territory: { territoryId: "t-child", order: 3 },
          tags: [],
          actions: [{ id: "act-5", actionId: "", props: [] }],
          actants: [actant("l-1", EntityEnums.Position.Actant1)],
        },
      }),
    ]);
    await storage.relations.insert(conn, [
      { id: "rel-9", type: "HOL", entityIds: ["c-5", "c-6"] },
      { id: "rel-10", type: "AEE", entityIds: ["a-2", "c-5"] },
      { id: "rel-11", type: "IMP", entityIds: ["a-2", "a-3"] },
      { id: "rel-12", type: "SUS", entityIds: ["a-3", "c-6"] },
      { id: "rel-13", type: "A1S", entityIds: ["a-3", "c-7"] },
      { id: "rel-14", type: "A2S", entityIds: ["a-2", "c-7"] },
      { id: "rel-15", type: "SYN", entityIds: ["c-6", "c-7", "c-8"] },
      { id: "rel-16", type: "ANT", entityIds: ["c-5", "c-7"] },
      { id: "rel-17", type: "PRR", entityIds: ["c-6", "c-7"] },
      { id: "rel-18", type: "SAR", entityIds: ["a-2", "a-3"] },
      { id: "rel-19", type: "REL", entityIds: ["a-3", "c-5"] },
      { id: "rel-20", type: "IDE", entityIds: ["p-3", "p-4"] },
      { id: "rel-21", type: "PRR", entityIds: ["c-8", "c-8"] },
    ]);
  });

  it("ordered relation edges walk from entityIds[0] to [1], the inverse ones back", async () => {
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:HOL", { entityId: "c-6" })])).toEqual(["c-5"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("I_R:HOL", { entityId: "c-5" })])).toEqual(["c-6"]);
    expect(await explore({ entityClasses: [C.Action] }, [edge("R:AEE", { entityId: "c-5" })])).toEqual(["a-2"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("I_R:AEE", { entityId: "a-2" })])).toEqual(["c-5"]);
    expect(await explore({ entityClasses: [C.Action] }, [edge("R:IMP", { entityId: "a-3" })])).toEqual(["a-2"]);
    expect(await explore({ entityClasses: [C.Action] }, [edge("R:SUS", { entityId: "c-6" })])).toEqual(["a-3"]);
    expect(await explore({ entityClasses: [C.Action] }, [edge("R:A1S", { entityId: "c-7" })])).toEqual(["a-3"]);
    expect(await explore({ entityClasses: [C.Action] }, [edge("R:A2S", { entityId: "c-7" })])).toEqual(["a-2"]);
    expect(await explore({ entityClasses: [C.Action] }, [edge("R:AEE", { entityClasses: [C.Concept] })])).toEqual(["a-2"]);
    expect(await explore({ entityClasses: [C.Action] }, [edge("R:IMP")])).toEqual(["a-2"]);
    expect(await explore({ entityClasses: [C.Action] }, [edge("R:IMP", { entityId: "a-2" })])).toEqual([]);
  });

  it("unordered relation edges match through any partner", async () => {
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:SYN", { entityId: "c-7" })])).toEqual(["c-6", "c-8"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:SYN", { entityClasses: [C.Concept] })])).toEqual(["c-3", "c-4", "c-6", "c-7", "c-8"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:ANT", { entityId: "c-5" })])).toEqual(["c-7"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:ANT", { entityId: "c-7" })])).toEqual(["c-5"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:PRR", { entityId: "c-6" })])).toEqual(["c-7"]);
    // a self loop: the row holds c-8 twice, so c-8 is its own partner
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:PRR", { entityId: "c-8" })])).toEqual(["c-8"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:PRR", { entityClasses: [C.Concept] })])).toEqual(["c-6", "c-7", "c-8"]);
    expect(await explore({ entityClasses: [C.Action] }, [edge("R:SAR", { entityId: "a-3" })])).toEqual(["a-2"]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("R:IDE", { entityId: "p-4" })])).toEqual(["p-3"]);
    expect(await explore({ entityClasses: [C.Action] }, [edge("R:REL", { entityId: "c-5" })])).toEqual(["a-3"]);
    expect(await explore({ entityClasses: [C.Action] }, [edge("R:REL")])).toEqual(["a-3"]);
    expect(await explore({ entityClasses: [C.Action] }, [edge("R:REL", { entityClasses: [C.Person] })])).toEqual([]);
  });

  it("relation edges check an unpinned target's status on the far-side entity, R: on any partner", async () => {
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:SCL", { entityClasses: [C.Concept], entityStatuses: [st("1")] })])).toEqual(["c-2"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:SCL", { entityClasses: [C.Concept], entityStatuses: [st("0")] })])).toEqual(["c-1"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("R:SCL", { entityStatuses: [st("2")] })])).toEqual([]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("R:", { entityClasses: [C.Concept], entityStatuses: [st("1")] })])).toEqual(["p-2"]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("R:", { entityClasses: [C.Concept] })])).toEqual(["p-1", "p-2"]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("R:", { entityClasses: [C.Location] })])).toEqual(["p-1"]);
  });

  it("a node's entityStatuses narrow its base; a status-constrained target is an id set every edge matches against", async () => {
    expect(await explore({ entityClasses: [C.Concept], entityStatuses: [st("1")] })).toEqual(["c-3"]);
    expect(await explore({ entityClasses: [C.Concept], entityStatuses: [st("2")] })).toEqual([]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("HP:V", { entityStatuses: [st("1")] })])).toEqual(["c-1"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("EP:T", { entityStatuses: [st("1")] })])).toEqual([]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("EP:T", { entityStatuses: [st("0")] })])).toEqual(["c-1"]);
    // no entity has status 2: the target set is empty and the edge matches nothing
    expect(await explore({ entityClasses: [C.Concept] }, [edge("HP:V", { entityStatuses: [st("2")] })])).toEqual([]);
    expect(await explore(S, [edge("I_IS:S", { entityClasses: [C.Person], entityStatuses: [st("0")] })])).toEqual(["s-1", "s-3", "s-4"]);
  });

  it("the inverse prop edges emit the types and values of the target entities' own props", async () => {
    expect(await explore({ entityClasses: [C.Concept] }, [edge("I_EP:T", { entityId: "c-1" })])).toEqual(["c-2"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("I_HP:V", { entityId: "c-1" })])).toEqual(["c-3"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("I_EP:T")])).toEqual(["c-2"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("I_HP:V", { entityClasses: [C.Concept] })])).toEqual(["c-3"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("I_HP:V", { entityClasses: [C.Person] })])).toEqual([]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("HP:V", { entityClasses: [C.Concept] })])).toEqual(["c-1"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("HP:V", { entityClasses: [C.Person] })])).toEqual([]);
    // EP:T has no class narrowing: an empty target with a class matches any filled type
    expect(await explore({ entityClasses: [C.Concept] }, [edge("EP:T", { entityClasses: [C.Person] })])).toEqual(["c-1"]);
  });

  it("SC, SI and their inverses read actant classifications and identifications", async () => {
    expect(await explore(S, [edge("SC", { entityId: "c-2" })])).toEqual(["s-1"]);
    expect(await explore(S, [edge("SC", { entityId: "c-6" })])).toEqual(["s-4"]);
    expect(await explore(S, [edge("SC")])).toEqual(["s-1", "s-4"]);
    expect(await explore(S, [edge("SI", { entityId: "c-3" })])).toEqual(["s-1"]);
    expect(await explore(S, [edge("SI")])).toEqual(["s-1", "s-4"]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("I_SI", { entityId: "c-3" })])).toEqual(["p-1"]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("I_SI", { entityId: "c-7" })])).toEqual(["p-4"]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("I_SI")])).toEqual(["p-1", "p-4"]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("I_SC", { entityId: "c-6" })])).toEqual(["c-5"]);
  });

  it("I_IS:PS, I_IS:A and an unconstrained I_IS: match by target, by class or by presence", async () => {
    expect(await explore(S, [edge("I_IS:PS", { entityId: "p-4" })])).toEqual(["s-4"]);
    expect(await explore(S, [edge("I_IS:PS")])).toEqual(["s-4"]);
    expect(await explore(S, [edge("I_IS:A", { entityId: "a-1" })])).toEqual(["s-1"]);
    // s-5's only action is unlinked: it has an action, but none of class Action
    expect(await explore(S, [edge("I_IS:A", { entityClasses: [C.Action] })])).toEqual(["s-1", "s-4"]);
    expect(await explore(S, [edge("I_IS:A")])).toEqual(["s-1", "s-4", "s-5"]);
    expect(await explore(S, [edge("I_IS:")])).toEqual(["s-1", "s-2", "s-3", "s-4", "s-5"]);
    expect(await explore(S, [edge("I_IS:", { entityClasses: [C.Territory] })])).toEqual(["s-1", "s-2", "s-4", "s-5"]);
    expect(await explore(S, [edge("I_IS:", { entityClasses: [C.Action] })])).toEqual(["s-1", "s-4"]);
  });

  // RethinkDB drops s-3 (no data.actions) from the class-narrowed scan; the lax jsonpath keeps it
  itPg("I_IS: with a class keeps a statement without actions", async () => {
    expect(await explore(S, [edge("I_IS:", { entityClasses: [C.Person] })])).toEqual(["s-1", "s-2", "s-3", "s-4"]);
  });

  it("IS:S, IS:A1, IS:A2, IS:PS and IS:A emit the entity in that position of the target statements", async () => {
    expect(await explore({ entityClasses: [C.Person] }, [edge("IS:S", { entityId: "s-1" })])).toEqual(["p-1"]);
    expect(await explore({ entityClasses: [C.Location] }, [edge("IS:A1", { entityId: "s-1" })])).toEqual(["l-1"]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("IS:A2", { entityId: "s-1" })])).toEqual(["p-2"]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("IS:PS", { entityId: "s-4" })])).toEqual(["p-4"]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("IS:PS", { entityId: "s-1" })])).toEqual([]);
    expect(await explore({ entityClasses: [C.Action] }, [edge("IS:A", { entityId: "s-1" })])).toEqual(["a-1"]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("IS:S")])).toEqual(["p-1", "p-2", "p-3"]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("IS:", { entityId: "s-4" })])).toEqual(["p-3", "p-4"]);
    expect(await explore({ entityClasses: [C.Action] }, [edge("IS:")])).toEqual(["a-1", "a-2"]);
  });

  // RethinkDB raises on s-3 (data.actions read inside concatMap); PostgreSQL reads an absent array as empty
  itPg("IS:A without a target skips a statement without actions", async () => {
    expect(await explore({ entityClasses: [C.Action] }, [edge("IS:A")])).toEqual(["a-1", "a-2"]);
  });

  it("the territory edges read the lineage, the subtree and the direct territory", async () => {
    expect(await explore(T, [edge("I_SUT:", { entityId: "s-1" })])).toEqual(["t-root"]);
    expect(await explore(T, [edge("I_SUT:", { entityId: "s-3" })])).toEqual([]);
    expect(await explore(T, [edge("I_SUT:")])).toEqual(["t-child", "t-root"]);
    expect(await explore(S, [edge("SUT:")])).toEqual(["s-1", "s-2", "s-4", "s-5"]);
    expect(await explore(T, [edge("CT:", { entityId: "t-grand" })])).toEqual(["t-child", "t-root"]);
    expect(await explore(T, [edge("CT:D", { entityId: "t-grand" })])).toEqual(["t-child"]);
    expect(await explore(T, [edge("CT:", { entityId: "t-root" })])).toEqual([]);
    expect(await explore(T, [edge("CT:")])).toEqual(["t-child", "t-root"]);
    expect(await explore(T, [edge("CT:D")])).toEqual(["t-child", "t-root"]);
    // the SUB toggle picks the walk depth on the tree edges and never widens the target; EQ finds nothing here
    expect(await explore(T, [edge("CT:", { entityId: "t-grand", includeSubordinates: true })])).toEqual(["t-child", "t-root"]);
    expect(await explore(T, [edge("CT:", { entityId: "t-grand", includeEquivalents: true })])).toEqual(["t-child", "t-root"]);
    expect(await explore(T, [edge("I_CT:", { entityId: "t-root" })])).toEqual(["t-child"]);
    expect(await explore(T, [edge("I_CT:", { entityId: "t-root", includeSubordinates: true })])).toEqual(["t-child", "t-grand"]);
    expect(await explore(T, [edge("I_CT:", { entityId: "t-child" })])).toEqual(["t-grand"]);
    expect(await explore(T, [edge("I_CT:", { entityId: "t-grand" })])).toEqual([]);
    expect(await explore(T, [edge("I_CT:")])).toEqual(["t-child", "t-grand"]);
  });

  it("I_HR:R emits the resources the pinned target entities reference", async () => {
    expect(await explore({ entityClasses: [C.Resource] }, [edge("I_HR:R", { entityId: "c-1" })])).toEqual(["r-1"]);
    expect(await explore({ entityClasses: [C.Resource] }, [edge("I_HR:R", { entityId: "s-1" })])).toEqual(["r-1"]);
  });

  // RethinkDB raises on an entity without `references` (runIsReferenceResourceEdge reads e("references") unguarded inside concatMap); PostgreSQL reads it as empty
  itPg("I_HR:R without a pinned target reads every entity of the classes and skips a string references field", async () => {
    expect(await explore({ entityClasses: [C.Resource] }, [edge("I_HR:R", { entityClasses: [C.Concept] })])).toEqual(["r-1"]);
    expect(await explore({ entityClasses: [C.Resource] }, [edge("I_HR:R", { entityClasses: [C.Person] })])).toEqual([]);
    expect(await explore({ entityClasses: [C.Resource] }, [edge("I_HR:R")])).toEqual(["r-1"]);
  });
});

describe("explore: EAT:, the entities anchored under a territory", () => {
  const E = { entityClasses: [C.Action, C.Concept, C.Location, C.Person, C.Resource, C.Statement, C.Territory] };
  /** a document as a save stores it: the entity ids by class and the anchors tree of the content */
  const document = (id: string, content: string, entityIds: Partial<Record<EntityEnums.Class, string[]>>): Row => ({
    id,
    title: id,
    content,
    entityIds,
    anchors: JSON.parse(
      JSON.stringify(AnchorsNode.buildAnchorsTree(content, entityIds as Record<EntityEnums.Class, string[]>))
    ),
  });

  beforeAll(async () => {
    await storage.entities.insert(conn, [
      entity("t-leaf", C.Territory, ["Leaf territory"], { data: { parent: { territoryId: "t-child", order: 9 } } }),
      entity("t-bare", C.Territory, ["Unanchored territory"], { data: { parent: { territoryId: "t-root", order: 9 } } }),
      entity("t-cross", C.Territory, ["Crossed territory"], { data: { parent: false } }),
      entity("t-after", C.Territory, ["Territory after the crossed one"], { data: { parent: false } }),
      entity("t-open", C.Territory, ["Territory with a lone opening tag"], { data: { parent: false } }),
      // with t-leaf, more territories of one label than either adapter looks up through the documents index
      ...Array.from({ length: 105 }, (_, i) => entity(`t-many-${i}`, C.Territory, [`Leaf lookalike ${i}`], { data: { parent: false } })),
    ]);
    await storage.documents.insert(
      conn,
      document(
        "d-2",
        "<c-4>a</c-4> <s-1> <c-2>j</c-2> </s-1> <t-root> <p-2>b</p-2> <t-child> <l-1>c</l-1> <s-2> <c-1>d</c-1> </s-2> </t-child> </t-root>",
        { T: ["t-root", "t-child"], P: ["p-2"], L: ["l-1"], S: ["s-1", "s-2"], C: ["c-4", "c-2", "c-1"] }
      )
    );
    await storage.documents.insert(
      conn,
      document("d-3", "<t-child> <p-1>e</p-1> </t-child> <t-leaf> <r-2>f</r-2> </t-leaf>", {
        T: ["t-child", "t-leaf"],
        P: ["p-1"],
        R: ["r-2"],
      })
    );
    // s-3 opens inside t-cross and closes after t-after, so the tree nests t-after below t-cross
    await storage.documents.insert(
      conn,
      document("d-4", "<t-cross> <a-1>g</a-1> <s-3> h </t-cross> <t-after> <c-3>i</c-3> </t-after> </s-3>", {
        T: ["t-cross", "t-after"],
        A: ["a-1"],
        S: ["s-3"],
        C: ["c-3"],
      })
    );
    await storage.documents.insert(conn, document("d-5", "<t-open> <r-1>k</r-1>", { T: ["t-open"], R: ["r-1"] }));
  });

  it("emits every entity anchored inside the territory's span, at any depth", async () => {
    expect(await explore(E, [edge("EAT:", { entityId: "t-root" })])).toEqual(["c-1", "l-1", "p-2", "s-2", "t-child"]);
    expect(await explore({ entityClasses: [C.Person] }, [edge("EAT:", { entityId: "t-root" })])).toEqual(["p-2"]);
  });

  it("reads the span of the territory in every document that anchors it", async () => {
    expect(await explore(E, [edge("EAT:", { entityId: "t-child" })])).toEqual(["c-1", "l-1", "p-1", "s-2"]);
  });

  it("a territory anchored nowhere spans nothing", async () => {
    expect(await explore(E, [edge("EAT:", { entityId: "t-bare" })])).toEqual([]);
  });

  it("the SUB toggle adds the spans of the subTs, wherever they are anchored", async () => {
    expect(await explore(E, [edge("EAT:", { entityId: "t-root", includeSubordinates: true })])).toEqual([
      "c-1",
      "l-1",
      "p-1",
      "p-2",
      "r-2",
      "s-2",
      "t-child",
    ]);
  });

  it("only a territory's anchor opens a span", async () => {
    // c-1 lies inside the anchor of s-2, and c-2 inside s-1 outside every territory
    expect(await explore(E, [edge("EAT:", { entityId: "s-2" })])).toEqual([]);
    expect(await explore({ entityClasses: [C.Concept] }, [edge("EAT:")])).toEqual(["c-1", "c-3"]);
  });

  it("an anchor crossing the end of the span keeps what follows the span out", async () => {
    expect(await explore(E, [edge("EAT:", { entityId: "t-cross" })])).toEqual(["a-1", "s-3"]);
    expect(await explore(E, [edge("EAT:", { entityId: "t-after" })])).toEqual(["c-3"]);
  });

  it("a territory tag that never closes spans nothing", async () => {
    expect(await explore(E, [edge("EAT:", { entityId: "t-open" })])).toEqual([]);
  });

  it("a long list of target territories reads the same spans", async () => {
    expect(await explore(E, [edge("EAT:", { label: "Leaf" })])).toEqual(["r-2"]);
  });

  it("without a target reads the span of every territory", async () => {
    expect(await explore(E, [edge("EAT:")])).toEqual([
      "a-1",
      "c-1",
      "c-3",
      "l-1",
      "p-1",
      "p-2",
      "r-2",
      "s-2",
      "s-3",
      "t-child",
    ]);
  });

  it("an unpinned target narrows to the territories passing its filters and conditions", async () => {
    expect(await explore(E, [edge("EAT:", { label: "Leaf territory" })])).toEqual(["r-2"]);
    expect(await explore(E, [edge("EAT:", node({}, [edge("I_CT:", { entityId: "t-child" })]))])).toEqual(["r-2"]);
    expect(await explore(E, [edge("EAT:", { label: "no such territory" })])).toEqual([]);
  });

  it("a negative edge keeps the entities anchored outside the span or nowhere", async () => {
    expect(
      await explore({ entityClasses: [C.Resource] }, [edge("EAT:", { entityId: "t-leaf" }, Query.EdgeLogic.Negative)])
    ).toEqual(["r-1"]);
  });
});
