"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Checkbox } from "@/components/ui/checkbox";
import { saveWhatsappRecibosAction } from "../../actions";

type Recibos = { readReceipts: boolean; typingIndicator: boolean };

/**
 * Lo que ve el cliente en WhatsApp. Se guarda al cambiar cada casilla.
 * Meta solo muestra «escribiendo…» junto con el leído, así que con el leído
 * apagado la casilla del typing queda deshabilitada (su valor se conserva).
 */
export function RecibosWhatsapp({ initial }: { initial: Recibos }) {
  const [values, setValues] = useState<Recibos>(initial);
  const [pending, startTransition] = useTransition();

  const cambiar = (patch: Partial<Recibos>) => {
    const antes = values;
    setValues({ ...values, ...patch });
    startTransition(async () => {
      const res = await saveWhatsappRecibosAction(patch);
      if (res.ok) toast.success(res.message);
      else {
        setValues(antes);
        toast.error(res.message);
      }
    });
  };

  return (
    <fieldset className="space-y-3" disabled={pending}>
      <legend className="sr-only">Lo que ve el cliente en WhatsApp</legend>
      <div className="flex items-start gap-3">
        <Checkbox
          id="readReceipts"
          checked={values.readReceipts}
          onCheckedChange={(checked) => cambiar({ readReceipts: checked === true })}
          aria-describedby="readReceipts-help"
        />
        <div className="space-y-0.5">
          <label htmlFor="readReceipts" className="text-sm cursor-pointer">
            Marcar como leído
          </label>
          <p id="readReceipts-help" className="text-xs text-muted-foreground">
            El cliente ve las palomitas azules cuando el agente lee su mensaje. Si la conversación está con el equipo (escalada o con la IA apagada), se marcan cuando alguien responde, no al abrir el chat. El contador de no leídos de la bandeja funciona igual.
          </p>
        </div>
      </div>
      <div className="flex items-start gap-3">
        <Checkbox
          id="typingIndicator"
          checked={values.readReceipts && values.typingIndicator}
          disabled={!values.readReceipts}
          onCheckedChange={(checked) => cambiar({ typingIndicator: checked === true })}
          aria-describedby="typingIndicator-help"
        />
        <div className="space-y-0.5">
          <label
            htmlFor="typingIndicator"
            className={values.readReceipts ? "text-sm cursor-pointer" : "text-sm text-muted-foreground"}
          >
            Mostrar «escribiendo…»
          </label>
          <p id="typingIndicator-help" className="text-xs text-muted-foreground">
            {values.readReceipts
              ? "El cliente ve que le están escribiendo mientras se prepara la respuesta."
              : "WhatsApp solo muestra «escribiendo…» junto con el leído. Prende «Marcar como leído» para usarlo."}
          </p>
        </div>
      </div>
    </fieldset>
  );
}
