"use client";

import { useActionState, type ReactNode } from "react";
import { executeCommand, type IndependentCommand } from "./commands";

export function CommandForm({ command, id, submit, children, disabled = false }: {
  command: IndependentCommand; id?: string; submit: string; children?: ReactNode; disabled?: boolean;
}) {
  const [state, action, pending] = useActionState(executeCommand.bind(null, command), { message: "" });
  return <form action={action} className="independent-form">
    {id && <input type="hidden" name="id" value={id}/>}
    {!disabled && <>{children}
      <button type="submit" className="text-button" disabled={pending}>{pending ? "处理中…" : submit}</button>
    </>}
    {state.message && <p role={state.ok ? "status" : "alert"}>{state.message}</p>}
    {state.code && disabled && !pending && <label className="field">一次性邀请码
      <input className="invitation-code" value={state.code} readOnly autoComplete="off" spellCheck={false}/>
    </label>}
  </form>;
}
