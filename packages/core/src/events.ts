import type { RiskReason } from "./risk-engine.js";
import type { TransactionStatus, DecidedBy } from "./types.js";

/**
 * Domain events emitted by the API after a database commit.
 * Prompt 2's voice layer subscribes to these. Payloads carry ids only – never phone numbers.
 */
export interface DomainEvents {
  /** MEDIUM payment completed: call the senior with a warning; note to trusted person. */
  WARNING_REQUIRED: {
    bankId: string;
    customerId: string;
    transactionId: string;
    amountPaise: number;
    reasons: RiskReason[];
  };
  /** HIGH payment held: call the trusted person for APPROVE / REJECT before holdExpiresAt. */
  DECISION_REQUIRED: {
    bankId: string;
    customerId: string;
    transactionId: string;
    trustedPersonId: string | null;
    amountPaise: number;
    holdExpiresAt: Date;
    reasons: RiskReason[];
  };
  /** Payment attempted while the stop switch is on. */
  BLOCKED_BY_STOP_SWITCH: {
    bankId: string;
    customerId: string;
    transactionId: string;
    amountPaise: number;
  };
  /** A held payment reached a final state. */
  PAYMENT_DECIDED: {
    bankId: string;
    customerId: string;
    transactionId: string;
    status: TransactionStatus;
    decidedBy: DecidedBy;
  };
  /** Payment DECLINED or EXPIRED: call the senior to offer the stop switch and recovery help. */
  STOP_RECOVER_REQUIRED: {
    bankId: string;
    customerId: string;
    transactionId: string;
    outcome: "DECLINED" | "EXPIRED";
  };
  /** Bank started enrolment: call the senior (ENROL flow). */
  ENROLMENT_REQUESTED: {
    bankId: string;
    customerId: string;
  };
  /** A trusted person was nominated and must consent. */
  TRUSTED_PERSON_CONSENT_REQUIRED: {
    bankId: string;
    customerId: string;
    trustedPersonId: string;
  };
  /** Change of trusted person requested; old trusted person is alerted. */
  TRUSTED_PERSON_CHANGE_REQUESTED: {
    bankId: string;
    customerId: string;
    changeId: string;
    oldTrustedPersonId: string;
    newTrustedPersonId: string;
    effectiveAt: Date;
  };
  /** Change applied after cooling period. */
  TRUSTED_PERSON_CHANGED: {
    bankId: string;
    customerId: string;
    changeId: string;
    oldTrustedPersonId: string;
    newTrustedPersonId: string;
  };
  STOP_SWITCH_CHANGED: {
    bankId: string;
    customerId: string;
    on: boolean;
  };
}

export type DomainEventName = keyof DomainEvents;
export type DomainEventHandler<K extends DomainEventName> = (payload: DomainEvents[K]) => void | Promise<void>;

export interface EventBus {
  on<K extends DomainEventName>(name: K, handler: DomainEventHandler<K>): () => void;
  /** Runs all handlers in registration order; a failing handler never stops the others. */
  emit<K extends DomainEventName>(name: K, payload: DomainEvents[K]): Promise<void>;
}

export function createEventBus(onError: (name: DomainEventName, err: unknown) => void): EventBus {
  const handlers = new Map<DomainEventName, DomainEventHandler<DomainEventName>[]>();
  return {
    on(name, handler) {
      const list = handlers.get(name) ?? [];
      list.push(handler as DomainEventHandler<DomainEventName>);
      handlers.set(name, list);
      return () => {
        const current = handlers.get(name) ?? [];
        handlers.set(
          name,
          current.filter((h) => h !== (handler as DomainEventHandler<DomainEventName>)),
        );
      };
    },
    async emit(name, payload) {
      for (const h of handlers.get(name) ?? []) {
        try {
          await h(payload);
        } catch (err) {
          onError(name, err);
        }
      }
    },
  };
}
