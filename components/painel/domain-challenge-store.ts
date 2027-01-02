import { useMemo, useSyncExternalStore } from "react";

/**
 * O valor do registro TXT de posse nasce uma vez e o servidor só guarda o hash (nunca o texto puro). Para o lojista não perder
 * o valor ao navegar ou recarregar, ele fica só na aba do navegador dele (sessionStorage), até o domínio ser confirmado ou o
 * desafio expirar. É um valor que vai ser publicado no DNS público de qualquer jeito, e nunca sai do navegador.
 */
export interface StoredChallenge {
  value: string;
  expiresAt: string | null;
}

const EVENT = "os-domain-challenge";
const keyFor = (domainId: string) => `os-domain-challenge:${domainId}`;

export function saveChallenge(domainId: string, challenge: StoredChallenge): void {
  try {
    window.sessionStorage.setItem(keyFor(domainId), JSON.stringify(challenge));
  } catch {
    // Navegação privada sem armazenamento: a tela oferece "Gerar registros novos".
  }
  window.dispatchEvent(new Event(EVENT));
}

export function clearChallenge(domainId: string): void {
  try {
    window.sessionStorage.removeItem(keyFor(domainId));
  } catch {
    // nada a limpar
  }
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

export function useStoredChallenge(domainId: string): StoredChallenge | null {
  const raw = useSyncExternalStore(
    subscribe,
    () => {
      try {
        return window.sessionStorage.getItem(keyFor(domainId));
      } catch {
        return null;
      }
    },
    () => null,
  );
  return useMemo(() => {
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<StoredChallenge>;
      if (typeof parsed.value !== "string" || !parsed.value) return null;
      return { value: parsed.value, expiresAt: parsed.expiresAt ?? null };
    } catch {
      return null;
    }
  }, [raw]);
}
