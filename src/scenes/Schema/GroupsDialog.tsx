import React, { useState } from "react"
import styled from "styled-components"
import {
  Button,
  Dialog,
  ForwardRef,
  Input,
  Overlay,
  Text,
} from "../../components"
import {
  getTableKindLabel,
  type GroupOperation,
  type SchemaGroup,
  type TableKind,
} from "../../utils/questdb/types"
import { validateGroupName } from "./schemaGroups"

const Form = styled.form`
  display: grid;
  gap: 1.2rem;
  padding-top: 2rem;

  ${Dialog.Description}, ${Dialog.ActionButtons} {
    margin: 0;
  }
`

const Field = styled.div`
  margin: 0 2rem;
`

export const GroupEditDialog = ({
  groups,
  group,
  kind,
  onApply,
  onClose,
}: {
  groups: SchemaGroup[]
  group?: SchemaGroup
  kind: TableKind
  onApply?: (operation: GroupOperation) => Promise<"saved" | "conflict">
  onClose: () => void
}) => {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const [name, setName] = useState("")
  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (pending || !onApply) return
    let operation: GroupOperation
    if (group) {
      operation = { kind, type: "delete", groupId: group.id }
    } else {
      const result = validateGroupName(groups, name)
      if (!result.ok) {
        setError(result.error)
        return
      }
      operation = { kind, type: "create", name: result.groupName }
    }
    setPending(true)
    setError(undefined)
    try {
      if ((await onApply(operation)) === "saved") {
        onClose()
        return
      }
      setError("The group layout changed. Your edit was not saved. Try again.")
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : "Could not save group changes.",
      )
    }
    setPending(false)
  }

  return (
    <Dialog.Root open onOpenChange={(open) => !open && !pending && onClose()}>
      <Dialog.Portal>
        <ForwardRef>
          <Overlay primitive={Dialog.Overlay} />
        </ForwardRef>
        <Dialog.Content>
          <Dialog.Title>
            {group
              ? `Delete group "${group.name}" from ${getTableKindLabel(kind)}s?`
              : `New group in ${getTableKindLabel(kind)}s`}
          </Dialog.Title>
          <Form onSubmit={(event) => void submit(event)}>
            <Dialog.Description>
              {group
                ? "Members will become ungrouped. No database objects will be deleted."
                : "Choose a name for the group."}
            </Dialog.Description>
            {!group && (
              <Field>
                <Input
                  aria-label="New group name"
                  autoComplete="off"
                  data-hook="table-group-name-input"
                  disabled={pending}
                  placeholder="New group name"
                  value={name}
                  onChange={(event) => {
                    setName(event.target.value)
                    setError(undefined)
                  }}
                />
              </Field>
            )}
            {(!onApply || error) && (
              <Field role="alert">
                <Text color="statusDanger">
                  {onApply ? error : "Group editing is unavailable."}
                </Text>
              </Field>
            )}
            <Dialog.ActionButtons>
              <Dialog.Close asChild>
                <Button type="button" variant="secondary" disabled={pending}>
                  Cancel
                </Button>
              </Dialog.Close>
              <Button
                type="submit"
                variant={group ? "dangerGhost" : "secondary"}
                disabled={pending || !onApply}
              >
                {pending && (group ? "Deleting..." : "Creating...")}
                {!pending && (group ? "Delete group" : "Create")}
              </Button>
            </Dialog.ActionButtons>
          </Form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
