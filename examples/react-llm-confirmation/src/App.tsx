import * as React from "react"
import {
  CommandInput,
  MultimodalGroup,
  MultimodalPage,
  MultimodalProvider,
  defineAction,
  useActionExecutor,
  useInteractionApi,
  type IntentResolver,
} from "@xue160709/omni-ui-react"
import { OmniDevTools } from "@xue160709/omni-ui-react/devtools"
import { useActiveInteractionTurn, useInteractionTurn } from "@xue160709/omni-ui-react/advanced"

type Account = {
  id: string
  name: string
  owner: string
  plan: "Starter" | "Growth" | "Enterprise"
  balance: number
  archived: boolean
}

const archiveAccount = defineAction<{ accountId: string }>({
  id: "account.archive",
  title: "Archive account",
  description: "Move an account out of the active customer list",
  attachTo: { entityType: "account" },
  executeScope: "object",
  risk: "high",
  modelCallable: true,
  voiceCallable: false,
  confirmation: {
    required: true,
    expiresInMs: 30_000,
  },
  paramsFrom: ({ target }) => ({ accountId: target.entity?.id }),
  paramsSchema: {
    safeParse(input) {
      const value = input as Record<string, unknown>
      return typeof value.accountId === "string"
        ? { success: true, data: { accountId: value.accountId } }
        : { success: false, error: "accountId must be a string" }
    },
  },
})

const mockLlmResolver: IntentResolver = {
  id: "mock-llm-account-ops",
  kind: "model",
  async resolve({ utterance, snapshot }) {
    const normalized = utterance.toLowerCase()
    if (!/archive|remove|close/.test(normalized)) {
      return {
        status: "unsupported",
        utterance,
        confidence: 0,
        reason: "The mock model only handles archive requests.",
      }
    }

    const account = snapshot.visibleObjects
      .filter((object) => object.entity?.type === "account")
      .find((object) => normalized.includes((object.label ?? "").toLowerCase()))

    if (!account) {
      return {
        status: "needs_clarification",
        utterance,
        confidence: 0.55,
        reason: "Which account should be archived?",
        targetCandidates: snapshot.visibleObjects
          .filter((object) => object.entity?.type === "account")
          .slice(0, 3)
          .map((object) => ({ id: object.id, confidence: 0.5 })),
      }
    }

    return {
      status: "resolved",
      utterance,
      intent: "account.archive",
      actionId: "account.archive",
      targetId: account.id,
      confidence: 0.94,
      resolverId: "mock-llm-account-ops",
      reason: "Mock model matched an account label and proposed a high-risk action.",
    }
  },
}

export function App() {
  return (
    <MultimodalProvider resolvers={[mockLlmResolver]} resolverMode="llm-first">
      <AccountsWorkspace />
    </MultimodalProvider>
  )
}

function AccountsWorkspace() {
  const [accounts, setAccounts] = React.useState<Account[]>([
    { id: "acct_acme", name: "Acme Corp", owner: "Mina", plan: "Enterprise", balance: 12400, archived: false },
    { id: "acct_nova", name: "Nova Labs", owner: "Jules", plan: "Growth", balance: 3100, archived: false },
    { id: "acct_ember", name: "Ember Studio", owner: "Ravi", plan: "Starter", balance: 490, archived: false },
  ])

  useActionExecutor(
    archiveAccount,
    async ({ accountId }) => {
      setAccounts((current) =>
        current.map((account) =>
          account.id === accountId ? { ...account, archived: true } : account
        )
      )
      return { status: "changed", data: { accountId } }
    },
    {
      conflictKey: ({ params }) => `account:${params.accountId}`,
    }
  )

  return (
    <MultimodalPage id="page.accounts" title="Accounts" route="/accounts">
      <main className="shell">
        <section className="workspace">
          <header className="toolbar">
            <div>
              <h1>Account Operations</h1>
              <p>Mock model resolver, high-risk confirmation, and Turn diagnostics.</p>
            </div>
            <CommandInput
              aria-label="Command"
              placeholder="Archive Acme Corp"
              className="command"
            />
          </header>
          <AccountTable accounts={accounts} />
        </section>
        <ControlPanel />
      </main>
    </MultimodalPage>
  )
}

function AccountTable({ accounts }: { accounts: Account[] }) {
  return (
    <div className="table" role="table" aria-label="Accounts">
      <div className="table-row table-head" role="row">
        <span>Name</span>
        <span>Owner</span>
        <span>Plan</span>
        <span>Balance</span>
        <span>Status</span>
      </div>
      {accounts.map((account, index) => (
        <MultimodalGroup
          key={account.id}
          id={`account.row.${account.id}`}
          role="row"
          label={account.name}
          entity={{ type: "account", id: account.id }}
          state={{ archived: account.archived, balance: account.balance, index: index + 1 }}
        >
          <div className="table-row" role="row" aria-label={account.name}>
            <span>{account.name}</span>
            <span>{account.owner}</span>
            <span>{account.plan}</span>
            <span>${account.balance.toLocaleString()}</span>
            <span className={account.archived ? "archived" : "active"}>
              {account.archived ? "Archived" : "Active"}
            </span>
          </div>
        </MultimodalGroup>
      ))}
    </div>
  )
}

function ControlPanel() {
  const api = useInteractionApi()
  const activeTurn = useActiveInteractionTurn()
  const latest = useInteractionTurn(api.lastResolution?.provenance?.turnId)
  const pendingTurn = activeTurn?.status === "awaiting_confirmation" ? activeTurn : undefined
  const targetId = pendingTurn?.pendingCommand?.targetId
  const targetLabel = api.snapshot.visibleObjects.find(object => object.id === targetId)?.label

  function statusMessage() {
    if (pendingTurn) return `Archive ${targetLabel ?? targetId}? Confirm to continue.`
    if (activeTurn?.status === "needs_clarification") return "Which account should be archived?"
    if (activeTurn) return `Status: ${activeTurn.status}`
    if (latest?.status === "cancelled") return "Cancelled pending archive request."
    if (latest?.status === "committed") return "Archive confirmed."
    if (latest) return latest.error?.message ?? `Result: ${latest.status}`
    return api.lastResolution ? "No archive action was requested." : "Ready"
  }

  return (
    <aside className="side-panel" data-mm-ignore="true">
      <div className="panel-section">
        <h2>Model prompt</h2>
        <button type="button" onClick={() => void api.submitUtterance("Archive Acme Corp")}>
          Archive Acme Corp
        </button>
        <button type="button" onClick={() => void api.submitUtterance("Archive Nova Labs")}>
          Archive Nova Labs
        </button>
      </div>

      <div className="panel-section">
        <h2>Confirmation</h2>
        <p role="status">{statusMessage()}</p>
        <div className="button-row">
          <button
            type="button"
            onClick={() => pendingTurn && void api.confirmTurn(pendingTurn.id)}
            disabled={!pendingTurn}
          >
            Confirm
          </button>
          <button
            type="button"
            onClick={() => pendingTurn && api.cancelTurn(pendingTurn.id, "User cancelled archive confirmation.")}
            disabled={!pendingTurn}
          >
            Cancel
          </button>
        </div>
      </div>

      <OmniDevTools className="devtools" />
    </aside>
  )
}
