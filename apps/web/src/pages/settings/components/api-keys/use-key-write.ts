import { syncStoredSession, useUserStore } from "@/stores/user";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { getWriteFailure, refreshApiKeys } from "./logic";

export interface IKeyDialogProps {
  onClose: () => void;
  onInspect: (name: string, notice: string) => void;
}

const ownsSession = (sessionId: string | null) =>
  sessionId === useUserStore.getState().sessionId && syncStoredSession();

export const completeKeyWrite = (
  client: QueryClient,
  sessionId: string | null,
  mounted: boolean,
  onSuccess: () => void,
) => {
  if (!ownsSession(sessionId)) return;
  // NOTE: 撤销响应可能晚于用户返回列表，刷新属于原会话，界面反馈只属于发起操作的弹窗。
  void refreshApiKeys(client, sessionId);
  if (mounted) onSuccess();
};

export const useKeyWrite = () => {
  const client = useQueryClient();
  const sessionId = useUserStore((state) => state.sessionId);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<ReturnType<typeof getWriteFailure>>();
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const needsReview =
    failure?.kind === "unknown" || failure?.kind === "refresh";

  const isCurrent = () => mounted.current && ownsSession(sessionId);

  // NOTE: 签发响应含一次性明文，不能进入 React Query 的 mutation 缓存。
  const write = async <T>(
    send: () => Promise<T>,
    onSuccess: (value: T) => void,
  ) => {
    if (inFlight.current || needsReview || !isCurrent()) return;
    inFlight.current = true;
    setPending(true);
    setFailure(undefined);
    try {
      const result = await send();
      completeKeyWrite(client, sessionId, mounted.current, () =>
        onSuccess(result),
      );
    } catch (error) {
      if (isCurrent()) setFailure(getWriteFailure(error));
    } finally {
      inFlight.current = false;
      if (mounted.current) setPending(false);
    }
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  return { write, failure, pending, needsReview, isCurrent };
};
