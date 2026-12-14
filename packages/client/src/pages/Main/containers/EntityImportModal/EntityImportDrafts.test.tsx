import { EntityEnums, RelationEnums, UserEnums } from "@inkvisitor/shared/enums";
import { IEntity, Relation } from "@inkvisitor/shared/types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SearchParamsProvider } from "hooks/useSearchParamsContext";
import React, { act, useEffect, useState } from "react";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { createRoot, Root } from "react-dom/client";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import store from "redux/store";
import { ThemeProvider } from "styled-components";
import theme from "Theme/theme";
import { ImportDraft, toggleLeftOut } from "utils/entityImport";
import { normalizeEntities } from "utils/entityImport/normalizeEntities";
import { saveStoredUser } from "utils/userStorage";
import { EntityImportDrafts } from "./EntityImportDrafts";

// the search for database entities a draft may duplicate fails while set
const search = vi.hoisted(() => ({ fails: false, results: [] as unknown[] }));

// Detail renders with no server behind it: every api call answers empty,
// except the signed-in user, whose options Detail reads
vi.mock("api", () => {
  const answer = async () => ({ data: [] });
  const calls: Record<string, unknown> = {
    isLoggedIn: () => true,
    entitiesSearch: async () => {
      if (search.fails) {
        throw new Error("network");
      }
      return { data: search.results };
    },
    usersGet: async () => ({ data: { options: { defaultLanguage: "eng", workingLanguages: [] } } }),
  };
  return {
    default: new Proxy({}, { get: (_target, key: string) => calls[key] ?? answer }),
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const newEntity = (item: Record<string, unknown>) =>
  normalizeEntities([item], { defaultLanguage: EntityEnums.Language.English }).entities[0].entity;

const existingEntity = (id: string, entityClass: EntityEnums.Class) =>
  ({
    id,
    class: entityClass,
    labels: [id],
    detail: "",
    language: EntityEnums.Language.English,
    status: EntityEnums.Status.Approved,
    notes: [],
    props: [],
    references: [],
    data: {},
    isTemplate: false,
  }) as IEntity;

const initialDraft: ImportDraft = {
  entities: [
    newEntity({
      id: "dog",
      class: "C",
      labels: ["TEST dog"],
      props: [{ type: "size", value: "animal", children: [{ type: "size" }] }],
      references: [{ resource: "book", value: "page" }],
    }),
    newEntity({ id: "hit", class: "A", labels: ["TEST hit"] }),
    newEntity({ id: "folio", class: "T", labels: ["TEST folio"], data: { parent: { territoryId: "T0" } } }),
    newEntity({ id: "rex", class: "P", labels: ["TEST rex"], data: { logicalType: "1" } }),
  ],
  relations: [
    { id: "r1", type: RelationEnums.Type.Superclass, entityIds: ["dog", "animal"] },
    { id: "r2", type: RelationEnums.Type.Synonym, entityIds: ["dog", "hound"] },
    { id: "r3", type: RelationEnums.Type.Classification, entityIds: ["rex", "dog"] },
    { id: "r4", type: RelationEnums.Type.SubjectSemantics, entityIds: ["hit", "animal"] },
  ] as Relation.IRelation[],
  existing: Object.fromEntries(
    [
      existingEntity("animal", EntityEnums.Class.Concept),
      existingEntity("hound", EntityEnums.Class.Concept),
      existingEntity("size", EntityEnums.Class.Concept),
      existingEntity("book", EntityEnums.Class.Resource),
      existingEntity("page", EntityEnums.Class.Value),
      existingEntity("T0", EntityEnums.Class.Territory),
    ].map((entity) => [entity.id, entity])
  ),
};

let latestDraft: ImportDraft = initialDraft;
const closed: string[] = [];
// changes the drafts as the modal does, for what happens outside the drafts
let changeDraft: (change: (current: ImportDraft) => ImportDraft) => void = () => {};

const Harness = () => {
  const [draft, setDraft] = useState(initialDraft);
  latestDraft = draft;
  useEffect(() => {
    changeDraft = (change) => setDraft((current) => change(current));
  }, []);
  return (
    <EntityImportDrafts
      draft={draft}
      onDraftChange={(change) => setDraft((current) => change(current))}
      onToggleLeftOut={(entityId) => closed.push(entityId)}
      onConflictChoice={() => {}}
      onAllConflictChoices={() => {}}
      onAppendTo={async () => false}
      undoableAppendIds={[]}
      onUndoAppend={() => {}}
      onRebase={() => {}}
      errors={[]}
      notes={[{ message: "a note" }]}
      actions={[{ message: "an action" }]}
    />
  );
};

let container: HTMLDivElement;
let root: Root;

// the url is the one of the page behind the modal
const renderDrafts = async (url = "/") => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <Provider store={store}>
        <ThemeProvider theme={theme}>
          <QueryClientProvider client={new QueryClient()}>
            <DndProvider backend={HTML5Backend}>
              <MemoryRouter initialEntries={[url]}>
                <SearchParamsProvider>
                  <Harness />
                </SearchParamsProvider>
              </MemoryRouter>
            </DndProvider>
          </QueryClientProvider>
        </ThemeProvider>
      </Provider>
    );
  });
};

describe("EntityImportDrafts", () => {
  beforeEach(async () => {
    await renderDrafts();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    search.results = [];
  });

  const text = () => container.textContent ?? "";

  const openTab = async (label: string) => {
    // the tab label element also holds the class letter, so match its text node
    const tab = [...container.querySelectorAll("*")].find((element) =>
      [...element.childNodes].some(
        (node) => node.nodeType === Node.TEXT_NODE && node.textContent === label
      )
    ) as HTMLElement | undefined;
    expect(tab).toBeDefined();
    await act(async () => tab!.click());
  };

  it("shows every draft in Detail, without the parts a draft has no use for", async () => {
    expect(text()).toContain("TEST dog");
    expect(text()).toContain("Metaproperties");
    expect(text()).toContain("References");
    expect(text()).toContain("Relations");
    expect(text()).not.toContain("Used in");
    expect(text()).not.toContain("Entity audits");
    expect(text()).not.toContain("Apply Template");

    await openTab("TEST hit");
    expect(text()).toContain("Valency");
    // the subject semantics relation of the draft, in the valency section
    expect(text()).toContain("SUSSemanticsCanimal");

    await openTab("TEST folio");
    expect(text()).toContain("Parent Territory");
    expect(text()).toContain("Protocol");
    // validation rules are not imported
    expect(text()).not.toContain("Validation");

    await openTab("TEST rex");
    expect(text()).toContain("Logical Type");
    // a relation between two drafts shows on both
    expect(text()).toContain("TEST dog");
  });

  it("writes Detail's edits into the draft", async () => {
    const detail = [...container.querySelectorAll("textarea")].find(
      (element) => element.value === ""
    ) as HTMLTextAreaElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      setValue.call(detail, "edited in the draft");
      detail.dispatchEvent(new Event("input", { bubbles: true }));
      detail.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
      detail.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });

    expect(latestDraft.entities[0].detail).toBe("edited in the draft");
  });

  it("opens and closes both lists of notes from either caret", async () => {
    const toggle = (title: string) =>
      [...container.querySelectorAll("button")].find((button) =>
        button.textContent?.startsWith(title)
      )!;
    expect(text()).toContain("a note");
    expect(text()).toContain("an action");

    await act(async () => toggle("Your actions").click());
    expect(text()).not.toContain("a note");
    expect(text()).not.toContain("an action");

    await act(async () => toggle("Notes on the import").click());
    expect(text()).toContain("a note");
    expect(text()).toContain("an action");
  });

  it("strikes the tag of a left-out new draft where another draft links to it", async () => {
    const struckRex = () =>
      [...document.getElementById("entity-import-draft-detail")!.querySelectorAll("*")].some(
        (element) =>
          element.textContent === "TEST rex" &&
          getComputedStyle(element).textDecoration.includes("line-through")
      );
    expect(text()).toContain("TEST rex");
    expect(struckRex()).toBe(false);

    await act(async () => changeDraft((current) => toggleLeftOut(current, "rex")));
    expect(struckRex()).toBe(true);
  });

  it("offers no candidate that another draft was appended to since the search", async () => {
    const stored = { ...existingEntity("stored-hit", EntityEnums.Class.Action), labels: ["TEST hit"] };
    search.results = [stored];
    await openTab("TEST hit");
    expect(text()).toContain("Possibly already in the database");

    // another draft is appended to the stored entity: it is a draft now
    await act(async () =>
      changeDraft((current) => ({
        ...current,
        entities: [...current.entities, { ...stored, labels: ["TEST strike"] }],
      }))
    );
    expect(text()).not.toContain("Possibly already in the database");
  });
});

describe("EntityImportDrafts when the search for duplicates fails", () => {
  beforeEach(async () => {
    search.fails = true;
    await renderDrafts();
  });

  afterEach(() => {
    search.fails = false;
    act(() => root.unmount());
    container.remove();
  });

  it("says so and searches again on request", async () => {
    const failure = "The search for this entity in the database failed.";
    expect(container.textContent).toContain(failure);

    search.fails = false;
    const button = [...container.querySelectorAll("button")].find(
      (element) => element.textContent === "search again"
    );
    expect(button).toBeDefined();
    await act(async () => button!.click());

    expect(container.textContent).not.toContain(failure);
  });
});

describe("EntityImportDrafts behind a selected root territory", () => {
  beforeEach(async () => {
    saveStoredUser("admin", "admin-id", UserEnums.Role.Admin);
    // the Detail box behind the modal shows the root territory, which only
    // the Owner may edit
    await renderDrafts("/#selectedDetail=T0&detail=T0");
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    localStorage.clear();
  });

  it("keeps the drafts editable for an admin", () => {
    const labelInput = [...container.querySelectorAll("input")].find(
      (input) => input.value === "TEST dog"
    );
    expect(labelInput).toBeDefined();
    expect(labelInput!.disabled).toBe(false);
  });
});
