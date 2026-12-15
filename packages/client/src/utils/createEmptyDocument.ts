import api from "api";
import { v4 as uuidv4 } from "uuid";

/**
 * Uploads a document with no text and returns its id. Its text is typed or
 * pasted in later, in the text edit mode of the annotator.
 */
export const createEmptyDocument = async (title: string): Promise<string> => {
  const documentId = uuidv4();
  await api.documentUpload({ id: documentId, title, content: "" });
  return documentId;
};
