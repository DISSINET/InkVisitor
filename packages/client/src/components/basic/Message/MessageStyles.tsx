import styled from "styled-components";
import { squircle } from "Theme/squircle";

interface StyledMessage {}
export const StyledMessage = styled.div<StyledMessage>`
  display: flex;
  align-items: center;
  color: ${({ theme }) => theme.color["warningText"]};
  background-color: ${({ theme }) => theme.color["warningMessage"]};
  padding: 0.5rem 0.75rem;
  /* one-line messages are about 3rem tall, so a 1.5rem squircle would make a pill */
  ${({ theme }) => squircle(theme.borderRadius["md"], theme.borderRadius["md"])}
  margin-top: ${({ theme }) => theme.space[1]};
  margin-bottom: ${({ theme }) => theme.space[1]};
  margin-right: ${({ theme }) => theme.space[1]};
  font-size: ${({ theme }) => theme.fontSize["xs"]};
  border: 1.5px solid ${({ theme }) => theme.color["warningBorder"]};
  gap: 0.5rem;
`;

export const StyledMessageTValidationContent = styled.div`
  display: inline-flex;
  flex-wrap: wrap;
  gap: 1px;
  align-items: center;
`;

export const StyledMessageDetailList = styled.div`
  display: flex;
  flex-direction: column;
  gap: ${({ theme }) => theme.space[1]};
  margin-top: ${({ theme }) => theme.space[1]};
`;

export const StyledMessageDetailRow = styled.div`
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: ${({ theme }) => theme.space[1]};
`;

export const StyledMessageOrigin = styled.div`
  display: inline-flex;
  align-items: center;
  margin-left: ${({ theme }) => theme.space[2]};
  padding-left: ${({ theme }) => theme.space[2]};
  border-left: 1px solid ${({ theme }) => theme.color["warningBorder"]};
  gap: ${({ theme }) => theme.space[2]};
  flex-wrap: wrap;
`;
export const StyledWarningIconWrap = styled.div`
  display: flex;
  align-items: center;
  transform: translate(0, -1px);
`;
export const StyledMessageContent = styled.div`
  display: inline-flex;
  flex-wrap: wrap;
  gap: ${({ theme }) => theme.space[2]};
`;

// what a rule accepts beyond the entities it names, said in the warning itself
// so the message describes the rule that actually rejected the entity
export const StyledMessageExpansion = styled.span`
  font-style: italic;
  white-space: pre-wrap;
`;
// a text run inside the flex row would lose its edge spaces, which keep it
// apart from the tags and notes beside it
export const StyledMessageText = styled.span`
  white-space: pre-wrap;
`;
export const StyledMessageCondition = styled(StyledMessageTValidationContent)`
  flex-basis: 100%;
  font-style: italic;
`;
