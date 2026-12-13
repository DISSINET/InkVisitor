import { EntityEnums } from "@inkvisitor/shared/enums";
import { UserOptions } from "@inkvisitor/shared/types/response-user";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CEntity } from "constructors";
import { EntityEditingContext, STORED_ENTITY_EDITING } from "hooks/useEntityEditing";
import { SearchParamsProvider } from "hooks/useSearchParamsContext";
import React, { act } from "react";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { createRoot, Root } from "react-dom/client";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import store from "redux/store";
import { ThemeProvider } from "styled-components";
import theme from "Theme/theme";
import { EntityTag } from "./EntityTag";

vi.mock("api", () => {
  const answer = async () => ({ data: [] });
  return { default: new Proxy({}, { get: () => answer }) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("EntityTag double click", () => {
  const entity = CEntity(
    { defaultLanguage: EntityEnums.Language.English } as UserOptions,
    EntityEnums.Class.Concept,
    "TEST draft"
  );
  let container: HTMLDivElement;
  let root: Root;

  // the tag of an unstored entity where a double click opens it as a draft
  const renderDraftTag = async (openUnstored: () => void, disableDoubleClick: boolean) => {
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
                    <EntityEditingContext.Provider
                      value={{
                        ...STORED_ENTITY_EDITING,
                        unstoredEntityIds: new Set([entity.id]),
                        offersStoredEntityFeatures: false,
                        openUnstored,
                      }}
                    >
                      <EntityTag entity={entity} disableDoubleClick={disableDoubleClick} />
                    </EntityEditingContext.Provider>
                  </SearchParamsProvider>
                </MemoryRouter>
              </DndProvider>
            </QueryClientProvider>
          </ThemeProvider>
        </Provider>
      );
    });
  };

  const doubleClickLabel = () =>
    act(async () => {
      const label = [...container.querySelectorAll("*")].find(
        (element) => element.children.length === 0 && element.textContent === "TEST draft"
      )!;
      label.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("opens the draft of an unstored entity", async () => {
    const openUnstored = vi.fn();
    await renderDraftTag(openUnstored, false);
    await doubleClickLabel();
    expect(openUnstored).toHaveBeenCalledWith(entity.id);
  });

  it("opens no draft when the tag is set to ignore double clicks", async () => {
    const openUnstored = vi.fn();
    await renderDraftTag(openUnstored, true);
    await doubleClickLabel();
    expect(openUnstored).not.toHaveBeenCalled();
  });
});
