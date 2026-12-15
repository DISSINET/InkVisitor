import { EntityEnums } from "@inkvisitor/shared/enums";
import { IDocument, IEntity } from "@inkvisitor/shared/types";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import api from "api";
import { Button, Loader, Submit } from "components";
import {
  DocumentModalExport,
  DocumentTitle,
  EntitySuggester,
  EntityTag,
} from "components/advanced";
import { useUserQuery } from "hooks/react-query";
import React, { useRef, useState } from "react";
import { FaDownload } from "react-icons/fa";
import { toast } from "react-toastify";
import { IcoLock } from "Theme/icons";
import { canManageResourceDocument } from "utils/canManageResourceDocument";
import { createEmptyDocument } from "utils/createEmptyDocument";
import {
  StyledAnnotatorHeader,
  StyledAnnotatorHeaderLock,
  StyledAnnotatorHeaderResource,
  StyledAnnotatorHeaderTitle,
  StyledInfoText,
  StyledLoadingDocument,
} from "./AnnotatorBoxStyles";

// a document needs a title, so an unlabelled resource lends its id
const resourceName = (resource: IEntity): string => resource.labels[0] || resource.id;

interface AnnotatorBoxHeader {
  selectedResource: IEntity | false;
  setSelectedResourceId: (id: string | false) => void;
  selectedDocument?: IDocument;
  selectedDocumentIsFetching: boolean;
  resources: IEntity[];
  onResourcePickerFocus?: () => void;
  canEditDocument: boolean;
  /** Name of the user holding the document's edit lock, or null when it is free. */
  lockHolderName?: string | null;
}

/**
 * Document identity for the annotator Box header, sitting beside the box label:
 * the document title, then the resource — a suggester until one is picked,
 * after that the resource tag with its export/unlink buttons.
 */
export const AnnotatorBoxHeader: React.FC<AnnotatorBoxHeader> = ({
  selectedResource,
  setSelectedResourceId,
  selectedDocument,
  selectedDocumentIsFetching,
  resources,
  onResourcePickerFocus,
  canEditDocument,
  lockHolderName = null,
}) => {
  const [showExportModal, setShowExportModal] = useState<boolean>(false);
  const [resourceToCreateDocumentFor, setResourceToCreateDocumentFor] = useState<IEntity | false>(
    false,
  );

  const queryClient = useQueryClient();
  const { data: userData } = useUserQuery();

  // A document uploaded for a resource it could not yet be linked to; a retry
  // links it instead of uploading another one.
  const unlinkedDocumentRef = useRef<{ resourceId: string; documentId: string } | null>(null);

  // The document gets the resource's label as its title and starts with no
  // text; it opens in the annotator, where its text is typed or pasted in
  // text edit mode.
  const createEmptyDocumentMutation = useMutation({
    mutationFn: async (resource: IEntity) => {
      let documentId =
        unlinkedDocumentRef.current?.resourceId === resource.id
          ? unlinkedDocumentRef.current.documentId
          : undefined;
      if (!documentId) {
        documentId = await createEmptyDocument(resourceName(resource));
        unlinkedDocumentRef.current = { resourceId: resource.id, documentId };
      }
      await api.entityUpdate(resource.id, { data: { documentId } });
      unlinkedDocumentRef.current = null;
    },
    onSuccess: async (_data, resource) => {
      queryClient.invalidateQueries({ queryKey: ["documents"] });
      queryClient.invalidateQueries({ queryKey: ["entity", resource.id] });
      // the resource has to be among the resources with a document before it
      // is selected, as the annotator looks the selected id up in that list
      await queryClient.invalidateQueries({ queryKey: ["resourcesWithDocuments"] });
      setResourceToCreateDocumentFor(false);
      setSelectedResourceId(resource.id);
    },
  });

  return (
    <StyledAnnotatorHeader>
      {!selectedResource && (
        <div onFocus={onResourcePickerFocus}>
          <EntitySuggester
            placeholder="select resource"
            categoryTypes={[EntityEnums.Class.Resource]}
            preSuggestions={resources}
            onPicked={(entity) => {
              if (resources.some((r) => r.id === entity.id)) {
                setSelectedResourceId(entity.id);
              } else if (canManageResourceDocument(userData, entity.id)) {
                setResourceToCreateDocumentFor(entity);
              } else {
                toast.warning("Resource does not have a document");
              }
            }}
          />
        </div>
      )}
      {selectedResource && (
        <StyledAnnotatorHeaderResource>
          <EntityTag
            fullWidth
            entity={selectedResource}
            button={
              selectedDocument && canEditDocument ? (
                <Button
                  inverted
                  color="info"
                  icon={<FaDownload size={11} />}
                  onClick={() => {
                    setShowExportModal(true);
                  }}
                  tooltipLabel="export document"
                  tooltipPosition="top"
                  shape="sharp"
                />
              ) : undefined
            }
            unlinkButton={{
              onClick: () => {
                setSelectedResourceId(false);
              },
              tooltipLabel: "use different resource",
            }}
          />
        </StyledAnnotatorHeaderResource>
      )}

      {/* Both occupy the same slot after the resource: the loader stands in for
          the title until the document it names has arrived. */}
      <StyledAnnotatorHeaderTitle>
        {selectedDocument ? (
          <DocumentTitle title={selectedDocument.title} width="full" noMargin />
        ) : (
          selectedDocumentIsFetching && (
            <StyledLoadingDocument>
              <Loader show size={16} />
              <StyledInfoText>Loading</StyledInfoText>
            </StyledLoadingDocument>
          )
        )}
      </StyledAnnotatorHeaderTitle>

      {lockHolderName && (
        <StyledAnnotatorHeaderLock title={`${lockHolderName} is editing this document`}>
          <IcoLock size={11} />
          <span>{lockHolderName} is editing</span>
        </StyledAnnotatorHeaderLock>
      )}

      {showExportModal && selectedDocument && (
        <DocumentModalExport
          documents={[selectedDocument]}
          onClose={() => setShowExportModal(false)}
        />
      )}

      <Submit
        title="Create empty document"
        text={`Resource "${
          resourceToCreateDocumentFor ? resourceName(resourceToCreateDocumentFor) : ""
        }" does not have a document. Create an empty one? Its text can then be typed or pasted in text edit mode.`}
        show={resourceToCreateDocumentFor !== false}
        submitLabel="Create"
        submitColor="primary"
        loading={createEmptyDocumentMutation.isPending}
        onSubmit={() =>
          resourceToCreateDocumentFor &&
          createEmptyDocumentMutation.mutate(resourceToCreateDocumentFor)
        }
        onCancel={() => setResourceToCreateDocumentFor(false)}
      />
    </StyledAnnotatorHeader>
  );
};
