import { userRoleDict } from "@inkvisitor/shared/dictionaries";
import { EntityEnums, UserEnums } from "@inkvisitor/shared/enums";
import { IResponseUser, IUser, IUserRight } from "@inkvisitor/shared/types";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import api from "api";
import { Box, Button, ButtonGroup, Loader, RoleBadge, Submit } from "components";
import { AttributeButtonGroup } from "components/advanced";
import { useTreeQuery, useUsersGetMoreQuery } from "hooks/react-query";
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { FaKey, FaToggleOff, FaToggleOn, FaUserCheck } from "react-icons/fa";
import { CellProps, Column, Row, useTable } from "react-table";
import { toast } from "react-toastify";
import { IcoTrash } from "Theme/icons";
import { ButtonSize } from "types";
import { getStoredUserId, getStoredUserRole } from "utils/userStorage";
import { UserListIdentityCell } from "./UserListIdentityCell/UserListIdentityCell";
import {
  ROW_FLASH_CLEAR_AFTER_MS,
  StyledEmptyCell,
  StyledRoleBadgeWrap,
  StyledTable,
  StyledTableWrapper,
  StyledTerritoryColumnAllLabel,
  StyledTh,
  StyledTHead,
  UserListRowFlash,
} from "./UserListStyles";
import { UserListResourceRightsCell } from "./UserListRightsCell/UserListResourceRightsCell";
import { UserListRightsCell } from "./UserListRightsCell/UserListRightsCell";
import { UserListTableRow } from "./UserListTableRow/UserListTableRow";
import { UserListToolbar } from "./UserListToolbar/UserListToolbar";
import { UsersUtils } from "./UsersUtils";
import {
  emptyUserListFilters,
  filterUsers,
  hasActiveUserListFilters,
  UserListFilters,
} from "./userListFilter";
import { readBlockedTerritoryIds, rightTerritoryIds } from "./userTerritoryRights";

const rolePriority: Record<UserEnums.Role, number> = {
  [UserEnums.Role.Owner]: 1,
  [UserEnums.Role.Admin]: 2,
  [UserEnums.Role.Editor]: 3,
  [UserEnums.Role.Viewer]: 4,
};

type CellType = CellProps<IResponseUser>;

interface UserList {}

export const UserList: React.FC<UserList> = React.memo(() => {
  const [removingUserId, setRemovingUserId] = useState<false | string>("");
  const [ownerRoleChange, setOwnerRoleChange] = useState<
    { userId: string; role: UserEnums.Role } | false
  >(false);
  const [filters, setFilters] = useState<UserListFilters>(emptyUserListFilters);
  const [rowFlash, setRowFlash] = useState<{
    userId: string;
    kind: Exclude<UserListRowFlash, false>;
  } | null>(null);
  const flashClearTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const queryClient = useQueryClient();

  const scheduleRowFlash = useCallback((userId: string, kind: Exclude<UserListRowFlash, false>) => {
    if (flashClearTimeoutRef.current) {
      clearTimeout(flashClearTimeoutRef.current);
    }
    setRowFlash({ userId, kind });
    flashClearTimeoutRef.current = setTimeout(() => {
      setRowFlash(null);
      flashClearTimeoutRef.current = null;
    }, ROW_FLASH_CLEAR_AFTER_MS);
  }, []);

  useEffect(() => {
    return () => {
      if (flashClearTimeoutRef.current) {
        clearTimeout(flashClearTimeoutRef.current);
      }
    };
  }, []);

  const currentUserRole = getStoredUserRole() as UserEnums.Role;
  const canVerifyManually =
    currentUserRole === UserEnums.Role.Admin || currentUserRole === UserEnums.Role.Owner;
  // only an owner grants the owner role
  const roleOptions = useMemo(
    () =>
      currentUserRole === UserEnums.Role.Owner
        ? userRoleDict
        : userRoleDict.filter((roleOption) => roleOption.value !== UserEnums.Role.Owner),
    [currentUserRole],
  );

  const { data: users, isFetching, isLoading } = useUsersGetMoreQuery();
  const { data: treeData } = useTreeQuery();

  const userComparator = (a: IResponseUser, b: IResponseUser): number => {
    // First, compare by role priority
    if (rolePriority[a.role] !== rolePriority[b.role]) {
      return rolePriority[a.role] - rolePriority[b.role];
    }

    // If roles are the same, compare by active status
    return b.active ? 1 : -1;
  };

  const localUsers = useMemo(() => {
    if (!users) {
      return [];
    }
    return [...users].sort(userComparator);
  }, [users]);

  const filteredUsers = useMemo(() => filterUsers(localUsers, filters), [localUsers, filters]);

  const removingUser = useMemo(() => {
    return removingUserId ? users?.find((d) => d.id === removingUserId) : false;
  }, [removingUserId]);

  const ownerRoleChangeUser = useMemo(() => {
    return ownerRoleChange ? users?.find((d) => d.id === ownerRoleChange.userId) : false;
  }, [ownerRoleChange, users]);
  const ownerRoleChangeName = ownerRoleChangeUser ? ownerRoleChangeUser.name : "";
  const grantsOwner = ownerRoleChange && ownerRoleChange.role === UserEnums.Role.Owner;

  const userMutation = useMutation({
    mutationFn: async (userChanges: Partial<Omit<IUser, "id">> & { id: IUser["id"] }) =>
      await api.usersUpdate(userChanges.id, userChanges),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["users"] });
      // the page header and audit tables read the single-user entry, not the list
      queryClient.invalidateQueries({ queryKey: ["user", variables.id] });
    },
  });

  const resetPasswordMutation = useMutation({
    mutationFn: async (userId: string) => await api.resetPassword(userId),
    onSuccess: (response) => {
      const body = response.data;
      const message = body.message ?? "";
      const password =
        typeof body.data === "string" && body.data.length > 0
          ? body.data
          : (message.match(/'([^']+)'/)?.[1] ?? "");

      toast.info(message, {
        autoClose: 6000,
        closeOnClick: false,
        style: { cursor: "copy" },
        onClick: () => {
          if (password) {
            navigator.clipboard.writeText(password);
            toast.info("Password copied to clipboard");
          }
        },
        closeButton: true,
        draggable: false,
      });
    },
  });

  const removeUserMutation = useMutation({
    mutationFn: async (user: IResponseUser) => await api.usersDelete(user.id),
    onSuccess: (data, variables) => {
      toast.info(`User ${variables.name} deleted!`);
      queryClient.invalidateQueries({ queryKey: ["users"] });
      setRemovingUserId(false);
    },
  });

  const changeRole = (userId: string, role: UserEnums.Role, onSettled?: () => void) => {
    userMutation.mutate(
      { id: userId, role },
      {
        onSuccess: () => {
          scheduleRowFlash(userId, "role");
        },
        onSettled,
      },
    );
  };

  const addRightToUser = (user: IResponseUser, territoryId: string, mode: "read" | "write") => {
    // remove this territory from the list if it was added before
    const newRights: IUserRight[] = [
      ...user.rights.filter((right) => right.territory !== territoryId),
    ];
    newRights.push({
      territory: territoryId,
      mode: mode as UserEnums.RoleMode,
    });
    userMutation.mutate({ id: user.id, rights: newRights });
  };

  const removeRightFromUser = (user: IResponseUser, territoryId: string) => {
    const newRights: IUserRight[] = [
      ...user.rights.filter((right) => right.territory !== territoryId),
    ];
    userMutation.mutate({ id: user.id, rights: newRights });
  };

  // Resource (annotate) assignments reuse the rights array with mode === Annotate,
  // where the `territory` field carries the Resource entity id.
  const isAnnotateRight = (right: IUserRight, resourceId?: string) =>
    right.mode === UserEnums.RoleMode.Annotate &&
    (resourceId === undefined || right.territory === resourceId);

  // one mutation covers the whole batch: a per-resource call would send rights
  // read before the previous call landed, and the last response would win
  const addResourceRightsToUser = (user: IResponseUser, resourceIds: string[]) => {
    const newRights: IUserRight[] = [
      ...user.rights.filter(
        (right) => !resourceIds.some((resourceId) => isAnnotateRight(right, resourceId)),
      ),
      ...resourceIds.map((resourceId) => ({
        territory: resourceId,
        mode: UserEnums.RoleMode.Annotate,
      })),
    ];
    userMutation.mutate({ id: user.id, rights: newRights });
  };

  const removeResourceRightFromUser = (user: IResponseUser, resourceId: string) => {
    const newRights: IUserRight[] = [
      ...user.rights.filter((right) => !isAnnotateRight(right, resourceId)),
    ];
    userMutation.mutate({ id: user.id, rights: newRights });
  };

  const removeAllResourceRightsFromUser = (user: IResponseUser) => {
    const newRights: IUserRight[] = [...user.rights.filter((right) => !isAnnotateRight(right))];
    userMutation.mutate({ id: user.id, rights: newRights });
  };

  const getRowId = useCallback((row: IResponseUser) => {
    return row.id;
  }, []);

  const columns = useMemo<Column<IResponseUser>[]>(
    () => [
      {
        Header: "",
        id: "Name",
        accessor: "name",
        Cell: ({ row }: CellType) => (
          <UserListIdentityCell
            user={row.original}
            allUsers={localUsers}
            userMutation={userMutation}
          />
        ),
      },
      {
        Header: "Role",
        id: "Role",
        Cell: ({ row }: CellType) => {
          const { id, role } = row.original;

          // nobody changes their own role, and only an owner changes an owner's,
          // so those rows state the role rather than offering a control
          if (
            id === getStoredUserId() ||
            (role === UserEnums.Role.Owner && currentUserRole !== UserEnums.Role.Owner)
          ) {
            return (
              <StyledRoleBadgeWrap>
                <RoleBadge role={role} />
              </StyledRoleBadgeWrap>
            );
          }

          return (
            <AttributeButtonGroup
              options={roleOptions.map((roleOption) => ({
                longValue: roleOption.label,
                shortValue: roleOption.label,
                selected: role === roleOption.value,
                onClick: () => {
                  if (role === roleOption.value) {
                    return;
                  }
                  if (
                    role === UserEnums.Role.Owner ||
                    roleOption.value === UserEnums.Role.Owner
                  ) {
                    setOwnerRoleChange({ userId: id, role: roleOption.value });
                    return;
                  }
                  changeRole(id, roleOption.value);
                },
              }))}
            />
          );
        },
      },
      {
        Header: "Read Territories",
        id: "territories-read",
        Cell: ({ row }: CellType) => {
          const { rights, territoryRights, role: userRole } = row.original;

          if (userRole === UserEnums.Role.Admin || userRole === UserEnums.Role.Owner) {
            return <StyledTerritoryColumnAllLabel>all</StyledTerritoryColumnAllLabel>;
          }

          return (
            <UserListRightsCell
              entityClass={EntityEnums.Class.Territory}
              assignedIds={rightTerritoryIds(rights, UserEnums.RoleMode.Read)}
              excludedIds={readBlockedTerritoryIds(
                treeData,
                rightTerritoryIds(rights, UserEnums.RoleMode.Write),
              )}
              entities={territoryRights?.map((right) => right.territory)}
              placeholder="assign a territory"
              invalidLabel="invalid T"
              removeTooltip="unassign territory from this user"
              onAdd={(territoryId) => addRightToUser(row.original, territoryId, "read")}
              onRemove={(territoryId) => removeRightFromUser(row.original, territoryId)}
            />
          );
        },
      },
      {
        Header: "Write Territories",
        id: "territories-write",
        Cell: ({ row }: CellType) => {
          const { rights, territoryRights, role: userRole } = row.original;

          if (userRole === UserEnums.Role.Admin || userRole === UserEnums.Role.Owner) {
            return <StyledTerritoryColumnAllLabel>all</StyledTerritoryColumnAllLabel>;
          }
          if (userRole !== UserEnums.Role.Editor) {
            return <StyledTerritoryColumnAllLabel>-</StyledTerritoryColumnAllLabel>;
          }

          return (
            <UserListRightsCell
              entityClass={EntityEnums.Class.Territory}
              assignedIds={rightTerritoryIds(rights, UserEnums.RoleMode.Write)}
              entities={territoryRights?.map((right) => right.territory)}
              placeholder="assign a territory"
              invalidLabel="invalid T"
              removeTooltip="unassign territory from this user"
              onAdd={(territoryId) => addRightToUser(row.original, territoryId, "write")}
              onRemove={(territoryId) => removeRightFromUser(row.original, territoryId)}
            />
          );
        },
      },
      {
        Header: "Annotate documents",
        id: "resources-annotate",
        Cell: ({ row }: CellType) => {
          const { rights, resourceRights, role: userRole, name } = row.original;

          if (userRole === UserEnums.Role.Admin || userRole === UserEnums.Role.Owner) {
            return <StyledTerritoryColumnAllLabel>all</StyledTerritoryColumnAllLabel>;
          }
          if (userRole !== UserEnums.Role.Editor) {
            return <StyledTerritoryColumnAllLabel>-</StyledTerritoryColumnAllLabel>;
          }

          return (
            <UserListResourceRightsCell
              userName={name}
              assignedIds={rights
                .filter((right: IUserRight) => isAnnotateRight(right))
                .map((right) => right.territory)}
              entities={resourceRights?.map((right) => right.resource)}
              onAdd={(resourceId) => addResourceRightsToUser(row.original, [resourceId])}
              onAddAll={(resourceIds) => addResourceRightsToUser(row.original, resourceIds)}
              onRemove={(resourceId) => removeResourceRightFromUser(row.original, resourceId)}
              onRemoveAll={() => removeAllResourceRightsFromUser(row.original)}
            />
          );
        },
      },
      {
        Header: "",
        id: "actions",
        Cell: ({ row }: CellType) => {
          const {
            id: userId,
            rights,
            territoryRights: territoryActants,
            active,
            verified,
            role,
          } = row.original;

          let activateTooltip = "activate user";
          if (!verified) {
            activateTooltip = "cannot activate unverified user";
          } else if (userId === getStoredUserId()) {
            activateTooltip = "cannot deactivate yourself";
          } else if (role === UserEnums.Role.Owner) {
            activateTooltip = "owner must be active";
          } else if (active) {
            activateTooltip = "deactivate user";
          }

          // only an owner deletes an owner or resets an owner's password; the
          // viewing owner is active, so another owner row is never the last
          // active owner
          const ownerActionDenied =
            role === UserEnums.Role.Owner && currentUserRole !== UserEnums.Role.Owner;
          let deleteTooltip = "delete user";
          if (userId === getStoredUserId()) {
            deleteTooltip = "cannot delete yourself";
          } else if (ownerActionDenied) {
            deleteTooltip = "only an owner can delete an owner";
          }

          let passwordTooltip =
            "set a new random password (copy by clicking on the notification)";
          if (ownerActionDenied) {
            passwordTooltip = "only an owner can reset an owner's password";
          } else if (!active) {
            passwordTooltip = "cannot reset the password of an inactive user";
          }

          return (
            <ButtonGroup $gap="no">
              <Button
                key="r"
                icon={<IcoTrash size={14} />}
                color="danger"
                tooltipLabel={deleteTooltip}
                disabled={userId === getStoredUserId() || ownerActionDenied}
                onClick={() => {
                  setRemovingUserId(userId);
                }}
                shape="rounded-left-sm"
                size={ButtonSize.Medium}
              />
              <Button
                icon={<FaKey size={14} />}
                tooltipLabel={passwordTooltip}
                color="warning"
                disabled={!active || ownerActionDenied}
                onClick={() => {
                  resetPasswordMutation.mutate(userId);
                }}
                shape="sharp-square"
                size={ButtonSize.Medium}
              />
              {canVerifyManually && !verified && (
                <Button
                  key="verify"
                  icon={<FaUserCheck size={14} />}
                  tooltipLabel="manually verify email (when activation mail was not received)"
                  color="info"
                  disabled={userMutation.isPending}
                  onClick={() => {
                    userMutation.mutate(
                      { id: userId, verified: true },
                      {
                        onSuccess: () => {
                          toast.success("User marked as verified");
                        },
                      },
                    );
                  }}
                  shape="sharp-square"
                  size={ButtonSize.Medium}
                />
              )}
              <Button
                icon={active ? <FaToggleOn size={14} /> : <FaToggleOff size={14} />}
                shape="rounded-right-sm"
                disabled={
                  !verified || userId === getStoredUserId() || role === UserEnums.Role.Owner
                }
                color={active ? "success" : "danger"}
                tooltipLabel={activateTooltip}
                onClick={() => {
                  const nextActive = !active;
                  userMutation.mutate(
                    { id: userId, active: nextActive },
                    {
                      onSuccess: () => {
                        scheduleRowFlash(userId, nextActive ? "activate" : "deactivate");
                      },
                    },
                  );
                }}
                size={ButtonSize.Medium}
              />
            </ButtonGroup>
          );
        },
      },
    ],
    [canVerifyManually, roleOptions, scheduleRowFlash, localUsers, treeData],
  );

  // an empty body during the first fetch is not yet an empty result
  const emptyBodyMessage = isLoading
    ? "loading users..."
    : hasActiveUserListFilters(filters)
      ? "no users match the filter"
      : "no users";

  const { getTableProps, getTableBodyProps, headerGroups, rows, prepareRow, visibleColumns } =
    useTable({
      columns,
      data: filteredUsers,
      getRowId,
    });

  // the wrapper paints the header band over the scrollbar column and starts the
  // scrollbar below it, so it needs the height the header row rendered
  const theadRef = useRef<HTMLTableSectionElement>(null);
  const [headerHeight, setHeaderHeight] = useState(0);
  useLayoutEffect(() => {
    const thead = theadRef.current;
    if (!thead) {
      return;
    }
    const update = () => setHeaderHeight(thead.getBoundingClientRect().height);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(thead);
    return () => observer.disconnect();
  }, []);

  return (
    <Box
      label="Users"
      disableHeaderClick
      disableScroll
      headerComponent={
        <UserListToolbar
          filters={filters}
          onFiltersChange={setFilters}
          filteredCount={filteredUsers.length}
          totalCount={localUsers.length}
          actions={<UsersUtils users={localUsers} />}
        />
      }
    >
      <StyledTableWrapper $headerHeight={headerHeight}>
        <StyledTable {...getTableProps()}>
          <StyledTHead ref={theadRef}>
            {headerGroups.map((headerGroup, key) => (
              <tr {...headerGroup.getHeaderGroupProps()} key={key}>
                {headerGroup.headers.map((column, key) => (
                  <StyledTh {...column.getHeaderProps()} key={key}>
                    {column.render("Header") as React.ReactNode}
                  </StyledTh>
                ))}
              </tr>
            ))}
          </StyledTHead>
          <tbody {...getTableBodyProps()}>
            {rows.map((row: Row<IResponseUser>, i: number) => {
              prepareRow(row);
              return (
                <UserListTableRow
                  index={i}
                  row={row}
                  flash={rowFlash?.userId === row.original.id ? rowFlash.kind : false}
                  key={row.id}
                />
              );
            })}

            {rows.length === 0 && (
              <tr>
                <StyledEmptyCell colSpan={visibleColumns.length}>
                  {emptyBodyMessage}
                </StyledEmptyCell>
              </tr>
            )}
          </tbody>
        </StyledTable>
        <Loader show={isFetching} />
      </StyledTableWrapper>

      <Submit
        title={`Deleting user ${removingUser ? removingUser.name : ""}`}
        text={`Do you really want to delete the user ${removingUser ? removingUser.name : ""}?`}
        show={removingUser != false}
        onSubmit={() => removingUser && removeUserMutation.mutate(removingUser)}
        onCancel={() => {
          setRemovingUserId(false);
        }}
        loading={removeUserMutation.isPending}
      />

      <Submit
        title={
          grantsOwner
            ? `Making ${ownerRoleChangeName} an owner`
            : `Taking the owner role from ${ownerRoleChangeName}`
        }
        text={
          grantsOwner
            ? `Do you really want to make ${ownerRoleChangeName} an owner?`
            : `Do you really want to change ${ownerRoleChangeName} from owner to ${ownerRoleChange ? ownerRoleChange.role : ""}?`
        }
        submitLabel={grantsOwner ? "Make owner" : "Change role"}
        show={ownerRoleChangeUser != false}
        onSubmit={() =>
          ownerRoleChange &&
          changeRole(ownerRoleChange.userId, ownerRoleChange.role, () => {
            setOwnerRoleChange(false);
          })
        }
        onCancel={() => {
          setOwnerRoleChange(false);
        }}
        loading={userMutation.isPending}
      />
    </Box>
  );
});
