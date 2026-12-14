import { IEntity, IResponseGeneric, Relation } from "@inkvisitor/shared/types";
import { AxiosResponse } from "axios";
import { Cloud } from "components";
import { useImportMark } from "hooks";
import { CopyUuidsButton, EntityTag } from "components/advanced";
import React, { useMemo } from "react";
import { UseMutationResult } from "@tanstack/react-query";
import {
  StyledCloudEntityWrapper,
  StyledRelation,
} from "../EntityDetailRelationTypeBlockStyles";

interface EntityDetailCloudRelation {
  relation: Relation.IRelation;
  entityId: string;
  entities: Record<string, IEntity>;
  relationUpdateMutation?: UseMutationResult<
    AxiosResponse<IResponseGeneric>,
    unknown,
    {
      relationId: string;
      changes: Partial<Relation.IRelation>;
    },
    unknown
  >;
  relationDeleteMutation?: UseMutationResult<
    AxiosResponse<IResponseGeneric>,
    unknown,
    string,
    unknown
  >;
  userCanEdit: boolean;
}
export const EntityDetailCloudRelation: React.FC<EntityDetailCloudRelation> = ({
  relation,
  entityId,
  entities,
  relationUpdateMutation,
  relationDeleteMutation,
  userCanEdit,
}) => {
  const importMark = useImportMark(relation.id);
  const handleCloudRemove = () => {
    if (relation.entityIds.length > 2) {
      const newEntityIds = relation.entityIds.filter((eId) => eId !== entityId);
      relationUpdateMutation?.mutate({
        relationId: relation.id,
        changes: { entityIds: newEntityIds },
      });
    } else {
      relationDeleteMutation?.mutate(relation.id);
    }
  };

  // entity for which the relation is shown
  const originEntity = useMemo<IEntity | undefined>(() => {
    return entities[entityId];
  }, [entities, entityId]);

  return (
    <div style={{ display: "grid" }}>
      {relation.entityIds.length > 0 && (
        // TODO: disable unlink for read mode
        <Cloud
          onUnlink={() => handleCloudRemove()}
          originEntity={originEntity}
          disabled={!userCanEdit}
          topRightSlot={<CopyUuidsButton uuids={relation.entityIds} />}
        >
          <StyledRelation $importMark={importMark}>
            {relation.entityIds.map((relationEntityId, key) => {
              const relationEntity = entities[relationEntityId];

              const isOrigin = relationEntityId === entityId;

              return (
                <React.Fragment key={key}>
                  {relationEntity && (
                    <StyledCloudEntityWrapper>
                      <EntityTag
                        fullWidth
                        entity={relationEntity}
                        isSelected={isOrigin}
                      />
                    </StyledCloudEntityWrapper>
                  )}
                </React.Fragment>
              );
            })}
          </StyledRelation>
        </Cloud>
      )}
    </div>
  );
};
