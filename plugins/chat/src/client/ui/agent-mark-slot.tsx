export interface AgentMarkSlotProps {
  readonly agentId: string;
  readonly size?: 12 | 14 | 16;
}

/** An empty place for an agent's mark. Agent plugins fill it, so a list can show one without needing them. */
export const AgentMarkSlot = (_props: AgentMarkSlotProps) => (
  <span data-part="agent-mark" class="flex shrink-0 empty:hidden" />
);
