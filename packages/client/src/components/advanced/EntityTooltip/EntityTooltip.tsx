import { Placement } from "@popperjs/core";
import {
  actionPartOfSpeechDict,
  certaintyDict,
  conceptPartOfSpeechDict,
  languageDict,
} from "@inkvisitor/shared/dictionaries";
import { EntityEnums, RelationEnums } from "@inkvisitor/shared/enums";
import {
  EntityTooltip as EntityTooltipNamespace,
  IEntity,
  Relation,
} from "@inkvisitor/shared/types";
import { useQuery } from "@tanstack/react-query";
import {
  maxTooltipAnchors,
  maxTooltipMultiRelations,
  maxLongTooltipAnchors,
  tooltipAnchorLines,
  tooltipAnchorLinesCompact,
  tooltipLabelSeparator,
} from "Theme/constants";
import { IcoCancel } from "Theme/icons";
import { ThemeColor } from "Theme/theme";
import api from "api";
import { LetterIcon, Tooltip } from "components";
import React, { useEffect, useMemo, useState } from "react";
import { AiOutlineTag, AiOutlineTags } from "react-icons/ai";
import { BiCommentDetail } from "react-icons/bi";
import { BsCardText } from "react-icons/bs";
import { ImListNumbered } from "react-icons/im";
import { MdOutlineLabel } from "react-icons/md";
import {
  getEntityRelationRules,
  getShortLabelByLetterCount,
} from "utils/utils";
import { EntityTooltipRelationTreeTable } from "./EntityTooltipRelationTreeTable/EntityTooltipRelationTreeTable";
import {
  StyledAnchorCount,
  StyledAnchorItem,
  StyledAnchorText,
  StyledAnchorTextContent,
  StyledBold,
  StyledDetail,
  StyledIconWrap,
  StyledLabel,
  StyledLetterIconWrap,
  StyledMoreText,
  StyledRelationTypeBlock,
  StyledRelations,
  StyledRow,
} from "./EntityTooltipStyles";
import { DocumentTitle } from "..";
import { RiNodeTree } from "react-icons/ri";

interface EntityTooltip {
  // entity
  entityId: string;
  entityClass: EntityEnums.Class;
  label?: string | React.ReactNode;
  alternativeLabels?: string[];
  language: EntityEnums.Language;
  detail?: string;
  text?: string;
  /**
   * Anchor contents carried on the entity itself, so anchored statements show
   * their text without waiting for the tooltip fetch. The fetched
   * `usedInDocuments` supersedes it once loaded - it adds document titles.
   */
  anchorTexts?: string[];
  itemsCount?: number;
  partOfSpeech?:
    | EntityEnums.ActionPartOfSpeech
    | EntityEnums.ConceptPartOfSpeech;
  // settings
  position?: Placement;
  color?: keyof ThemeColor;
  disabled?: boolean;
  /** The pointer goes through the tooltip; see Tooltip's `passThrough`. */
  passThrough?: boolean;

  tagHovered: boolean;

  referenceElement: HTMLDivElement | null;
  customTooltipAttributes?: { partLabel?: string; childCount?: number };
  isTemplate?: boolean;
  // an entity not stored yet: its tooltip shows only what the entity holds
  skipFetch?: boolean;
  // a line about the entity where the tag is shown, such as an import
  note?: string;
}

const getAnchorLines = (distinctCount: number) =>
  distinctCount > maxLongTooltipAnchors
    ? tooltipAnchorLinesCompact
    : tooltipAnchorLines;

export const EntityTooltip: React.FC<EntityTooltip> = ({
  // entity
  entityId,
  entityClass,
  label,
  alternativeLabels,
  language,
  detail,
  text,
  anchorTexts,
  itemsCount,
  partOfSpeech,
  // settings
  position,
  color,
  disabled,
  passThrough,

  tagHovered,
  //
  referenceElement,
  customTooltipAttributes,
  isTemplate = false,
  skipFetch = false,
  note,
}) => {
  const [tooltipData, setTooltipData] = useState<
    EntityTooltipNamespace.IResponse | false
  >(false);

  const [allowFetch, setAllowFetch] = useState(false);

  useEffect(() => {
    if (tagHovered) {
      const timer = setTimeout(() => setAllowFetch(true), 500);
      return () => {
        setAllowFetch(false);
        clearTimeout(timer);
      };
    }
  }, [tagHovered]);

  const { data, isFetching, isSuccess } = useQuery({
    queryKey: ["tooltip", entityId, allowFetch],
    queryFn: async () => {
      const res = await api.tooltipGet(entityId);
      setTooltipData(res.data ?? false);
      return res.data;
    },
    enabled: api.isLoggedIn() && !!entityId && allowFetch && !skipFetch,
  });

  // one entry per distinct anchor text in a document, with its count
  const anchors = useMemo(() => data?.usedInDocuments ?? [], [data]);
  // the clamp follows distinct texts, as anchorTexts does before the fetch,
  // so a text anchored in two documents does not shrink the open tooltip
  const anchorLines = useMemo(
    () => getAnchorLines(new Set(anchors.map((a) => a.anchorText)).size),
    [anchors]
  );
  const hiddenAnchorsCount = useMemo(
    () =>
      anchors
        .slice(maxTooltipAnchors)
        .reduce((sum, anchor) => sum + anchor.count, 0),
    [anchors]
  );

  // the remaining rows (part of speech, items count, alternative labels...)
  // only render alongside one of these, so they do not count as content
  const hasEntityInfo = Boolean(
    text || detail || label || anchorTexts?.length
  );

  const getActionPartOfSpeech = () =>
    actionPartOfSpeechDict.find((i) => i.value === partOfSpeech)?.label ?? "";

  const getConceptPartOfSpeech = () =>
    conceptPartOfSpeechDict.find((i) => i.value === partOfSpeech)?.label ?? "";

  const renderEntityInfo = useMemo(
    () => (
      <>
        {hasEntityInfo && (
          <>
            {label && (
              <StyledRow>
                <StyledIconWrap>
                  <AiOutlineTag />
                </StyledIconWrap>
                <StyledLabel>
                  <>
                    <StyledBold>{label}</StyledBold>
                    {" ("}
                    {languageDict.find((l) => l.value === language)?.label}
                    {partOfSpeech ? ", " : ""}
                    {entityClass === EntityEnums.Class.Action &&
                      partOfSpeech &&
                      getActionPartOfSpeech()}
                    {entityClass === EntityEnums.Class.Concept &&
                      partOfSpeech &&
                      getConceptPartOfSpeech()}
                    {")"}
                  </>
                </StyledLabel>
              </StyledRow>
            )}
            {note && (
              <StyledRow>
                <StyledIconWrap>
                  <IcoCancel />
                </StyledIconWrap>
                <StyledDetail>{note}</StyledDetail>
              </StyledRow>
            )}
            {customTooltipAttributes?.partLabel && (
              <StyledRow>
                <StyledIconWrap>
                  <MdOutlineLabel />
                </StyledIconWrap>
                <StyledDetail>{customTooltipAttributes.partLabel}</StyledDetail>
              </StyledRow>
            )}
            {text && (
              <StyledRow>
                <StyledIconWrap>{<BsCardText />}</StyledIconWrap>
                <StyledDetail>{text}</StyledDetail>
              </StyledRow>
            )}
            {detail && (
              <StyledRow>
                <StyledIconWrap>
                  <BiCommentDetail />
                </StyledIconWrap>
                <StyledDetail>{detail}</StyledDetail>
              </StyledRow>
            )}
            {itemsCount !== undefined && (
              <StyledRow>
                <StyledIconWrap>
                  <ImListNumbered />
                </StyledIconWrap>
                <StyledDetail>{itemsCount}</StyledDetail>
              </StyledRow>
            )}
            {(customTooltipAttributes?.childCount ?? 0) > 0 && (
              <StyledRow>
                <StyledIconWrap>
                  <RiNodeTree size={12} />
                </StyledIconWrap>
                <StyledDetail>
                  {customTooltipAttributes?.childCount}
                </StyledDetail>
              </StyledRow>
            )}
            {alternativeLabels && alternativeLabels.length > 0 && (
              <StyledRow>
                <StyledIconWrap>
                  <AiOutlineTags size={11} />
                </StyledIconWrap>
                <StyledDetail>
                  {alternativeLabels.map((altLabel, key) => {
                    return (
                      <React.Fragment key={key}>
                        {altLabel}
                        {key !== alternativeLabels.length - 1 ? ", " : ""}
                      </React.Fragment>
                    );
                  })}
                </StyledDetail>
              </StyledRow>
            )}
            {anchors.length > 0 ? (
              <StyledRow>
                <StyledIconWrap>
                  <BsCardText />
                </StyledIconWrap>
                <StyledDetail>
                  {anchors
                    .slice(0, maxTooltipAnchors)
                    .map((documentAnchor, index) => {
                      return (
                        <StyledAnchorItem key={index}>
                          <DocumentTitle
                            title={documentAnchor.document.title}
                            size="sm"
                          />
                          <StyledAnchorText>
                            <StyledAnchorTextContent
                              $lines={anchorLines}
                            >
                              {documentAnchor.anchorText}
                            </StyledAnchorTextContent>
                            {documentAnchor.count > 1 && (
                              <StyledAnchorCount>
                                ×{documentAnchor.count}
                              </StyledAnchorCount>
                            )}
                          </StyledAnchorText>
                        </StyledAnchorItem>
                      );
                    })}
                  {hiddenAnchorsCount > 0 && (
                    <StyledMoreText>
                      +{hiddenAnchorsCount} more anchors
                    </StyledMoreText>
                  )}
                </StyledDetail>
              </StyledRow>
            ) : (
              anchorTexts &&
              anchorTexts.length > 0 && (
                <StyledRow>
                  <StyledIconWrap>
                    <BsCardText />
                  </StyledIconWrap>
                  <StyledDetail>
                    {anchorTexts
                      .slice(0, maxTooltipAnchors)
                      .map((anchorText, index) => (
                        <StyledAnchorText key={index}>
                          <StyledAnchorTextContent
                            $lines={getAnchorLines(anchorTexts.length)}
                          >
                            {anchorText}
                          </StyledAnchorTextContent>
                        </StyledAnchorText>
                      ))}
                    {anchorTexts.length > maxTooltipAnchors && (
                      <StyledMoreText>
                        +{anchorTexts.length - maxTooltipAnchors} more texts
                      </StyledMoreText>
                    )}
                  </StyledDetail>
                </StyledRow>
              )
            )}
          </>
        )}
      </>
    ),
    [
      hasEntityInfo,
      text,
      detail,
      label,
      anchorTexts,
      anchors,
      anchorLines,
      hiddenAnchorsCount,
      itemsCount,
      tooltipData,
      language,
      partOfSpeech,
      entityClass,
      customTooltipAttributes,
      alternativeLabels,
    ]
  );

  const renderCloudRelations = (
    entities: Record<string, IEntity>,
    cloudRelationIds: string[]
  ) => {
    const filteredCloudRelationIds = cloudRelationIds.filter(
      (rId) => entities[rId]?.id !== entityId
    );
    return (
      <>
        {cloudRelationIds && (
          <StyledRelationTypeBlock>
            {filteredCloudRelationIds.map((cloudEntityId, key) => {
              const relationEntity = entities[cloudEntityId];

              return (
                <React.Fragment key={key}>
                  {`${relationEntity?.labels[0]}${
                    key !== filteredCloudRelationIds.length - 1
                      ? tooltipLabelSeparator
                      : ""
                  }`}
                </React.Fragment>
              );
            })}
          </StyledRelationTypeBlock>
        )}
      </>
    );
  };

  const hasRelations = useMemo(() => {
    if (!tooltipData) {
      return false;
    }
    return getEntityRelationRules(
      entityClass,
      RelationEnums.TooltipTypes,
      isTemplate
    ).some((t) => (tooltipData.relations[t]?.connections?.length ?? 0) > 0);
  }, [tooltipData, entityClass, isTemplate]);

  const renderRelations = useMemo(() => {
    if (tooltipData) {
      const { relations, entities } = tooltipData;

      const filteredTypes = getEntityRelationRules(
        entityClass,
        RelationEnums.TooltipTypes,
        isTemplate
      );

      return (
        <>
          {hasRelations && (
            <StyledRelations>
              {filteredTypes.map((relationType, key) => {
                const currentRelations = relations[relationType]?.connections;

                const hasConnection =
                  currentRelations && currentRelations.length > 0;

                const relationRule: Relation.RelationRule =
                  Relation.RelationRules[relationType]!;

                return (
                  <React.Fragment key={key}>
                    {hasConnection && (
                      <>
                        <StyledLetterIconWrap>
                          <LetterIcon
                            color="tooltipColor"
                            letter={relationType}
                          />
                        </StyledLetterIconWrap>
                        {relationRule.cloudType &&
                        currentRelations[0]?.entityIds ? (
                          renderCloudRelations(
                            entities,
                            currentRelations[0].entityIds
                          )
                        ) : (
                          <>
                            {relationRule.treeType ? (
                              <EntityTooltipRelationTreeTable
                                relationTreeArray={currentRelations}
                                entities={entities}
                              />
                            ) : (
                              // Multiple - Identification with certainty / classification
                              <StyledRelationTypeBlock>
                                {currentRelations &&
                                  currentRelations
                                    .slice(0, maxTooltipMultiRelations)
                                    .map((connection, key) => {
                                      const entity =
                                        entities[
                                          connection.entityIds[0] === entityId
                                            ? connection.entityIds[1]
                                            : connection.entityIds[0]
                                        ];
                                      const certainty = (
                                        connection as Relation.IConnection<Relation.IIdentification>
                                      ).certainty;

                                      return (
                                        <React.Fragment key={key}>
                                          {getShortLabelByLetterCount(
                                            entity?.labels[0],
                                            40
                                          )}
                                          {certainty
                                            ? ` (${certaintyDict[certainty]?.label})`
                                            : ""}
                                          {key < currentRelations.length - 1 &&
                                          key < maxTooltipMultiRelations - 1
                                            ? tooltipLabelSeparator
                                            : ""}
                                        </React.Fragment>
                                      );
                                    })}
                              </StyledRelationTypeBlock>
                            )}
                          </>
                        )}
                      </>
                    )}
                  </React.Fragment>
                );
              })}
            </StyledRelations>
          )}
        </>
      );
    }
  }, [tooltipData, hasRelations]);

  const renderContent = useMemo(
    () => (
      <>
        {renderEntityInfo}
        {renderRelations}
      </>
    ),
    [renderEntityInfo, renderRelations]
  );

  // an empty box with only the arrow is worse than no tooltip at all
  const showTooltip = !disabled && (hasEntityInfo || hasRelations);

  return (
    <>
      <Tooltip
        visible={showTooltip}
        referenceElement={referenceElement}
        content={renderContent}
        position={position}
        color={color}
        passThrough={passThrough}
      />
    </>
  );
};
