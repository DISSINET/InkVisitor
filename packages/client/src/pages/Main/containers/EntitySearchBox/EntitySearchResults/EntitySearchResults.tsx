import { EntityEnums } from "@inkvisitor/shared/enums";
import { IResponseEntity } from "@inkvisitor/shared/types";
import { useSpring } from "@react-spring/web";
import { Button } from "components";
import { EntityTag } from "components/advanced";
import { useSearchParams } from "hooks";
import React, { useMemo } from "react";
import { FaEdit } from "react-icons/fa";
import { List } from "react-window";
import { setTreeInitialized } from "redux/features/territoryTree/treeInitializeSlice";
import { useAppDispatch } from "redux/hooks";
import { scrollOverscanCount } from "Theme/constants";
import { IcoListTree } from "Theme/icons";
import {
  StyledResultsAnimatedWrap,
  StyledRow,
  StyledRowButton,
} from "./EntitySearchResultsStyles";

interface EntitySearchResults {
  results?: IResponseEntity[];
  height: number;
}
export const EntitySearchResults: React.FC<EntitySearchResults> = ({ results, height }) => {
  const data = useMemo(() => (results ? results : []), [results]);
  const animatedHeight = useSpring({
    height: `${height / 10}rem`,
    config: { tension: 195, friction: 20, mass: 1, clamp: true },
  });

  return (
    <>
      {results && results.length > 0 && (
        <StyledResultsAnimatedWrap style={animatedHeight}>
          <List
            rowProps={{ data }}
            rowCount={results.length}
            rowHeight={25}
            overscanCount={scrollOverscanCount}
            rowComponent={(props) => <Row {...props} />}
          />
        </StyledResultsAnimatedWrap>
      )}
    </>
  );
};

interface Row {
  data: IResponseEntity[];
  index: number;
  style: any;
}
const Row: React.FC<Row> = ({ data, index, style }) => {
  const entity = data[index];

  const dispatch = useAppDispatch();
  const { setStatementId, setTerritoryId } = useSearchParams();

  const renderButton = () => {
    // a territory template has no place in the tree
    if (entity.class === EntityEnums.Class.Territory && !entity.isTemplate) {
      return (
        <Button
          tooltipLabel="go to territory"
          color="plain"
          inverted
          shape="sharp"
          icon={<IcoListTree />}
          onClick={() => {
            // the tree unfolds the path to the selected territory only while uninitialized
            dispatch(setTreeInitialized(false));
            setTerritoryId(entity.id);
          }}
        />
      );
    }
    if (entity.class === EntityEnums.Class.Statement) {
      return (
        <Button
          tooltipLabel="open statement in editor"
          color="plain"
          inverted
          shape="sharp"
          icon={<FaEdit />}
          onClick={() => {
            setStatementId(entity.id);
            const territoryId = entity.data.territory?.territoryId;
            if (!entity.isTemplate && territoryId) {
              setTerritoryId(territoryId);
            }
          }}
        />
      );
    }
    return undefined;
  };

  const button = renderButton();

  return (
    <StyledRow style={style}>
      <EntityTag
        entity={entity}
        tooltipPosition="left"
        fullWidth
        button={button && <StyledRowButton>{button}</StyledRowButton>}
      />
    </StyledRow>
  );
};
