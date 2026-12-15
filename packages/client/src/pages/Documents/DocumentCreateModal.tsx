import {
  Button,
  ButtonGroup,
  CancelButton,
  Input,
  Loader,
  Modal,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalInputForm,
  ModalInputLabel,
  ModalInputWrap,
} from "components";
import React, { useState } from "react";

interface DocumentCreateModal {
  onCreate: (title: string) => void;
  onClose: () => void;
  isLoading: boolean;
}

/** Asks for the title of a new document that starts with no text. */
export const DocumentCreateModal: React.FC<DocumentCreateModal> = ({
  onCreate,
  onClose,
  isLoading,
}) => {
  const [title, setTitle] = useState("");
  const trimmedTitle = title.trim();

  const handleCreate = () => {
    if (trimmedTitle && !isLoading) {
      onCreate(trimmedTitle);
    }
  };

  return (
    <Modal showModal onClose={onClose} onEnterPress={handleCreate} width={350}>
      <ModalHeader title="Create empty document" />
      <ModalContent>
        <ModalInputForm alignLeft>
          <ModalInputLabel>title:</ModalInputLabel>
          <ModalInputWrap>
            <Input
              labelSpaceNoWrap
              placeholder="document title"
              onChangeFn={setTitle}
              value={title}
              changeOnType
              autoFocus
              width="full"
            />
          </ModalInputWrap>
        </ModalInputForm>
      </ModalContent>
      <ModalFooter>
        <ButtonGroup>
          <CancelButton key="cancel" onClick={onClose} />
          <Button
            key="submit"
            label="Create"
            color="info"
            onClick={handleCreate}
            disabled={!trimmedTitle || isLoading}
          />
        </ButtonGroup>
      </ModalFooter>
      <Loader show={isLoading} />
    </Modal>
  );
};
