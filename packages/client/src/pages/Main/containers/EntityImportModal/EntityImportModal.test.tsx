import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SearchParamsProvider } from "hooks/useSearchParamsContext";
import React, { act } from "react";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { createRoot, Root } from "react-dom/client";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { toast } from "react-toastify";
import store from "redux/store";
import { ThemeProvider } from "styled-components";
import theme from "Theme/theme";
import { EntityImportModal } from "./EntityImportModal";

// the server behind the modal: every call answers empty, except the entity
// lookups, which the test answers when it wants
const { entitiesGet, entitiesSearch, entityCreate, relationsGet } = vi.hoisted(() => ({
  entitiesGet: vi.fn(async (_ids: string[]) => ({ data: [] as unknown[] })),
  entitiesSearch: vi.fn(async () => ({ data: [] as unknown[] })),
  entityCreate: vi.fn(async () => ({ data: { result: true } })),
  relationsGet: vi.fn(async (_entityId: string) => ({ data: [] as unknown[] })),
}));
vi.mock("api", () => {
  const answer = async () => ({ data: [] });
  const calls: Record<string, unknown> = {
    entitiesGet,
    entitiesSearch,
    entityCreate,
    relationsGet,
    isLoggedIn: () => true,
  };
  return { default: new Proxy({}, { get: (_target, key: string) => calls[key] ?? answer }) };
});
// a test sets it to have the import answer this outcome before it writes anything
const { writeOutcome } = vi.hoisted(() => ({ writeOutcome: { current: undefined as unknown } }));
vi.mock("utils/entityImport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("utils/entityImport")>();
  return {
    ...actual,
    writeImport: (...args: Parameters<typeof actual.writeImport>) =>
      writeOutcome.current
        ? new Promise((resolve) => setTimeout(() => resolve(writeOutcome.current)))
        : actual.writeImport(...args),
  };
});
vi.mock("hooks/react-query", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useUserQuery: () => ({ data: { options: { defaultLanguage: "eng" } } }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
// the modal waits for a paint before it validates; a frame comes at once here
globalThis.requestAnimationFrame = (callback) => {
  callback(performance.now());
  return 0;
};

const buttonNamed = (label: string) =>
  [...document.querySelectorAll("button")].find((button) => button.textContent === label)!;

// the next task, by which the wait for a paint is over
const afterPaint = () => new Promise((resolve) => setTimeout(resolve));

// a click on a button that validates, and the validation up to its first
// unanswered server call
const clickValidating = (label: string) =>
  act(async () => {
    buttonNamed(label).click();
    await afterPaint();
  });

// a concept as the database stores it
const storedConcept = (id: string, label: string) => ({
  id,
  class: "C",
  labels: [label],
  detail: "",
  language: "eng",
  notes: [],
  data: {},
  props: [],
  references: [],
  isTemplate: false,
  updatedAt: "t1",
});

const pasteAndValidate = async (input: unknown) => {
  const textarea = document.querySelector("textarea") as HTMLTextAreaElement;
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(textarea, JSON.stringify(input));
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await clickValidating("Review");
};

describe("EntityImportModal", () => {
  let container: HTMLDivElement;
  let root: Root;
  const closeModal = vi.fn();
  const onImported = vi.fn();

  beforeEach(async () => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root.render(
        <Provider store={store}>
          <ThemeProvider theme={theme}>
            <QueryClientProvider client={new QueryClient()}>
              <DndProvider backend={HTML5Backend}>
                <MemoryRouter>
                  <SearchParamsProvider>
                    <EntityImportModal closeModal={closeModal} onImported={onImported} />
                  </SearchParamsProvider>
                </MemoryRouter>
              </DndProvider>
            </QueryClientProvider>
          </ThemeProvider>
        </Provider>
      );
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("creates nothing when closed while Create still checks the drafts", async () => {
    // Review: the input ids are free
    entitiesGet.mockResolvedValueOnce({ data: [] });
    await pasteAndValidate({ class: "C", labels: ["TEST dog"] });
    expect(buttonNamed("Import 1 entity")).toBeDefined();

    // Create: the check waits on the server, and the modal is closed meanwhile
    let answerCheck: (value: { data: never[] }) => void = () => {};
    entitiesGet.mockImplementationOnce(() => new Promise((resolve) => (answerCheck = resolve)));
    await clickValidating("Import 1 entity");
    await act(async () => buttonNamed("Cancel").click());
    expect(closeModal).toHaveBeenCalled();

    await act(async () => answerCheck({ data: [] }));

    expect(entityCreate).not.toHaveBeenCalled();
    expect(onImported).not.toHaveBeenCalled();
  });

  it("writes nothing when asked to close while Import still checks changed drafts", async () => {
    closeModal.mockClear();
    entityCreate.mockClear();
    entitiesGet.mockResolvedValueOnce({ data: [] });
    await pasteAndValidate([
      { class: "C", labels: ["TEST dog"] },
      { class: "C", labels: ["TEST cat"] },
    ]);
    const leaveOut = document.querySelector(
      'button[aria-label="leave out of the import"]'
    ) as HTMLButtonElement;
    await act(async () => leaveOut.click());

    // Import: the check waits on the server, and the user asks to close meanwhile
    let answerCheck: (value: { data: never[] }) => void = () => {};
    entitiesGet.mockImplementationOnce(() => new Promise((resolve) => (answerCheck = resolve)));
    await clickValidating("Import 1 entity");
    await act(async () => buttonNamed("Cancel").click());
    expect(buttonNamed("Keep editing")).toBeDefined();

    entitiesGet.mockResolvedValue({ data: [] });
    await act(async () => answerCheck({ data: [] }));
    await act(afterPaint);

    expect(entityCreate).not.toHaveBeenCalled();
    await act(async () => buttonNamed("Keep editing").click());
    expect(closeModal).not.toHaveBeenCalled();
    expect(buttonNamed("Import 1 entity")).toBeDefined();
  });

  it("validates on Cmd+Enter in the JSON field", async () => {
    entitiesGet.mockResolvedValueOnce({ data: [] });
    const textarea = document.querySelector("textarea") as HTMLTextAreaElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      setValue.call(textarea, JSON.stringify({ class: "C", labels: ["TEST dog"] }));
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () => {
      textarea.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true })
      );
      await afterPaint();
    });

    expect(buttonNamed("Import 1 entity")).toBeDefined();
  });

  it("opens the imported entities in Detail only when asked, Values left out", async () => {
    entitiesGet.mockResolvedValue({ data: [] });
    await pasteAndValidate([
      { class: "C", labels: ["TEST dog"] },
      { class: "V", labels: ["TEST small"] },
    ]);

    const box = document.querySelector(
      '[role="checkbox"][aria-label="Open in Detail after import"]'
    ) as HTMLElement;
    expect(box.getAttribute("aria-checked")).toBe("false");
    expect(document.querySelector('input[type="number"]')).toBeNull();
    await act(async () => box.click());
    expect(box.getAttribute("aria-checked")).toBe("true");
    // the count shows once the box is checked, capped by the entities that can open
    const field = document.querySelector('input[type="number"]') as HTMLInputElement;
    expect(field.value).toBe("1");
    expect(field.max).toBe("1");

    await clickValidating("Import 2 entities");
    await act(afterPaint);
    expect(onImported).toHaveBeenCalledWith(expect.any(Array), 1);
  });

  it("undoes an append to a database entity, back to the new draft", async () => {
    const stored = {
      id: "stored-dog",
      class: "C",
      labels: ["TEST dog"],
      detail: "",
      language: "eng",
      notes: [],
      data: {},
      props: [],
      references: [],
      isTemplate: false,
      updatedAt: "t1",
    };
    entitiesSearch.mockResolvedValue({ data: [stored] });
    entitiesGet.mockImplementation(async (ids: string[]) => ({
      data: ids.includes(stored.id) ? [stored] : [],
    }));

    await pasteAndValidate({ class: "C", labels: ["TEST dog"], detail: "canine" });
    await clickValidating("append to it");
    expect(buttonNamed("undo append")).toBeDefined();

    await act(async () => buttonNamed("undo append").click());
    expect(document.body.textContent).toContain(
      '"TEST dog" and its relations go back to how they were before the append.',
    );
    await act(async () => buttonNamed("Undo append").click());

    expect(buttonNamed("undo append")).toBeUndefined();
    expect(buttonNamed("append to it")).toBeDefined();
    expect(document.body.textContent).toContain('no longer appended to "TEST dog"');
    // the append and its undo are the user's actions, not notes of Review
    expect(document.body.textContent).toContain("Your actions (2)");
    expect(document.body.textContent).not.toContain("Notes on the import");
  });

  it("keeps the selection and the filter of the drafts through a conflict at Import", async () => {
    entitiesGet.mockResolvedValue({ data: [] });
    await pasteAndValidate([
      { class: "C", labels: ["TEST dog"] },
      { class: "C", labels: ["TEST cat"] },
    ]);
    const rowNamed = (label: string) =>
      [...document.querySelectorAll('[role="button"][aria-current]')].find((row) =>
        row.textContent?.includes(label)
      ) as HTMLElement;
    await act(async () => rowNamed("TEST cat").click());
    const filter = document.querySelector(
      'input[placeholder="filter by label"]'
    ) as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setValue.call(filter, "cat");
      filter.dispatchEvent(new Event("input", { bubbles: true }));
    });

    writeOutcome.current = { status: "conflict", errors: [{ message: "TEST conflict" }] };
    try {
      await clickValidating("Import 2 entities");
      expect(document.body.textContent).toContain("Creating 0/2");
      await act(afterPaint);
    } finally {
      writeOutcome.current = undefined;
    }

    expect(document.body.textContent).toContain("TEST conflict");
    expect(rowNamed("TEST cat").getAttribute("aria-current")).toBe("true");
    expect(
      (document.querySelector('input[placeholder="filter by label"]') as HTMLInputElement).value
    ).toBe("cat");
  });

  it("asks before closing when the drafts were changed", async () => {
    closeModal.mockClear();
    entitiesGet.mockResolvedValue({ data: [] });
    await pasteAndValidate([
      { class: "C", labels: ["TEST dog"] },
      { class: "C", labels: ["TEST cat"] },
    ]);
    const leaveOut = document.querySelector(
      'button[aria-label="leave out of the import"]'
    ) as HTMLButtonElement;
    await act(async () => leaveOut.click());

    await act(async () => buttonNamed("Cancel").click());
    expect(closeModal).not.toHaveBeenCalled();
    await act(async () => buttonNamed("Keep editing").click());
    expect(closeModal).not.toHaveBeenCalled();

    await act(async () => buttonNamed("Cancel").click());
    await act(async () => buttonNamed("Discard changes and close").click());
    expect(closeModal).toHaveBeenCalled();
  });

  it("closes without asking when a synonym only joined a stored cloud", async () => {
    closeModal.mockClear();
    const stored = {
      id: "stored-dog",
      class: "C",
      labels: ["TEST dog"],
      detail: "",
      language: "eng",
      notes: [],
      data: {},
      props: [],
      references: [],
      isTemplate: false,
    };
    entitiesGet.mockImplementation(async (ids: string[]) => ({
      data: ids.includes(stored.id) ? [stored] : [],
    }));
    relationsGet.mockImplementation(async (entityId: string) => ({
      data:
        entityId === stored.id
          ? [{ id: "s1", type: "SYN", entityIds: ["stored-dog", "stored-hound"] }]
          : [],
    }));
    try {
      await pasteAndValidate([
        { id: "stored-dog", class: "C", labels: ["TEST dog"] },
        {
          class: "C",
          labels: ["TEST pup"],
          relations: [{ type: "SYN", entityIds: ["stored-dog"] }],
        },
      ]);
      await act(afterPaint);
      expect(relationsGet).toHaveBeenCalledWith("stored-dog", {}, false, expect.anything());

      await act(async () => buttonNamed("Cancel").click());

      expect(closeModal).toHaveBeenCalled();
    } finally {
      relationsGet.mockReset();
      relationsGet.mockResolvedValue({ data: [] });
    }
  });

  it("keeps the stale issues of the other drafts through an undo of an append", async () => {
    const stored = storedConcept("stored-dog", "TEST dog");
    entitiesSearch.mockResolvedValue({ data: [stored] });
    entitiesGet.mockImplementation(async (ids: string[]) => ({
      data: ids.includes(stored.id) ? [stored] : [],
    }));
    await pasteAndValidate({ class: "C", labels: ["TEST dog"], detail: "canine" });
    await clickValidating("append to it");

    writeOutcome.current = {
      status: "conflict",
      errors: [
        { entityId: "stored-dog", message: "TEST dog changed", stale: true },
        { entityId: "stored-cat", message: "TEST cat changed", stale: true },
      ],
    };
    try {
      await clickValidating("Import 1 entity");
      await act(afterPaint);
    } finally {
      writeOutcome.current = undefined;
    }
    expect(document.body.textContent).toContain("TEST cat changed");

    await act(async () => buttonNamed("undo append").click());
    await act(async () => buttonNamed("Undo append").click());

    expect(document.body.textContent).not.toContain("TEST dog changed");
    expect(document.body.textContent).toContain("TEST cat changed");
  });

  it("counts the appended entities the import leaves unchanged", async () => {
    const info = vi.spyOn(toast, "info");
    const stored = storedConcept("stored-dog", "TEST dog");
    entitiesGet.mockImplementation(async (ids: string[]) => ({
      data: ids.includes(stored.id) ? [stored] : [],
    }));
    await pasteAndValidate({ id: "stored-dog", class: "C", labels: ["TEST dog"] });

    writeOutcome.current = {
      status: "created",
      entityIds: [],
      appendedIds: [],
      relationCount: 0,
      updatedRelationCount: 0,
      deletedRelationCount: 0,
    };
    try {
      await clickValidating("Import 1 entity");
      await act(afterPaint);
    } finally {
      writeOutcome.current = undefined;
    }

    expect(info).toHaveBeenCalledWith(
      "Imported 0 entities, 0 relations; 1 entity unchanged"
    );
  });

  it("names the stored entity as it is now when an append moved onto it is undone", async () => {
    const stored = storedConcept("stored-dog", "TEST dog");
    entitiesSearch.mockResolvedValue({ data: [stored] });
    entitiesGet.mockImplementation(async (ids: string[]) => ({
      data: ids.includes(stored.id) ? [stored] : [],
    }));
    await pasteAndValidate({ class: "C", labels: ["TEST dog"], detail: "canine" });
    await clickValidating("append to it");

    writeOutcome.current = {
      status: "conflict",
      errors: [{ entityId: "stored-dog", message: "TEST dog changed", stale: true }],
    };
    try {
      await clickValidating("Import 1 entity");
      await act(afterPaint);
    } finally {
      writeOutcome.current = undefined;
    }
    const renamed = { ...stored, labels: ["TEST hound"], updatedAt: "t2" };
    entitiesGet.mockImplementation(async (ids: string[]) => ({
      data: ids.includes(stored.id) ? [renamed] : [],
    }));
    await clickValidating("use the current database version");
    await act(afterPaint);

    await act(async () => buttonNamed("undo append").click());
    await act(async () => buttonNamed("Undo append").click());

    expect(document.body.textContent).toContain('no longer appended to "TEST hound"');
  });

  it("says what replace does, and shows it again before Import writes, with a way back", async () => {
    const info = vi.spyOn(toast, "info");
    const stored = { ...storedConcept("stored-dog", "TEST dog"), notes: ["TEST old note"] };
    entitiesGet.mockImplementation(async (ids: string[]) => ({
      data: ids.includes(stored.id) ? [stored] : [],
    }));
    await pasteAndValidate({
      id: "stored-dog",
      class: "C",
      labels: ["TEST dog"],
      notes: ["TEST new note"],
    });
    // the batch row comes first, above the drafts
    const notesMode = [...document.querySelectorAll("span")].find(
      (span) => span.textContent === "notesappendreplace"
    )!;
    const replace = [...notesMode.querySelectorAll("button")].find(
      (button) => button.textContent === "replace"
    )!;
    await act(async () => replace.click());
    // the row says what the mode in use does, naming its lists
    expect(document.body.textContent).toContain("Replace: stored notes the JSON leaves out go.");

    await clickValidating("Import 1 entity");
    expect(document.body.textContent).toContain("Replace: stored items the JSON leaves out go.");
    expect(document.body.textContent).toContain(
      "On 1 entity, replaces notes: removes 1 note, adds 1."
    );

    await act(async () => buttonNamed("Back").click());
    expect(document.body.textContent).not.toContain("replaces notes");

    await clickValidating("Import 1 entity");
    writeOutcome.current = {
      status: "created",
      entityIds: [],
      appendedIds: ["stored-dog"],
      relationCount: 0,
      updatedRelationCount: 0,
      deletedRelationCount: 0,
    };
    try {
      await clickValidating("Confirm");
      await act(afterPaint);
    } finally {
      writeOutcome.current = undefined;
    }
    expect(info).toHaveBeenCalledWith("Imported 0 entities, appended to 1 entity, 0 relations");
  });

  it("shows the stored relations that loaded when another appended entity's failed", async () => {
    const dog = storedConcept("stored-dog", "TEST dog");
    const cat = storedConcept("stored-cat", "TEST cat");
    const hound = storedConcept("stored-hound", "TEST hound");
    entitiesGet.mockImplementation(async (ids: string[]) => ({
      data: [dog, cat, hound].filter((entity) => ids.includes(entity.id)),
    }));
    relationsGet.mockImplementation(async (entityId: string) => {
      if (entityId === cat.id) {
        throw new Error("TEST failed");
      }
      return {
        data:
          entityId === dog.id
            ? [{ id: "s1", type: "SYN", entityIds: ["stored-dog", "stored-hound"] }]
            : [],
      };
    });
    try {
      await pasteAndValidate([
        { id: "stored-dog", class: "C", labels: ["TEST dog"], detail: "canine" },
        { id: "stored-cat", class: "C", labels: ["TEST cat"], detail: "feline" },
      ]);
      await act(afterPaint);
      await act(afterPaint);

      expect(document.body.textContent).toContain("TEST hound");
    } finally {
      relationsGet.mockReset();
      relationsGet.mockResolvedValue({ data: [] });
    }
  });
});
