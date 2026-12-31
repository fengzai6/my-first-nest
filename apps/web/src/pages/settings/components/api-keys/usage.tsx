import type { IApiKeyUsage } from "@/services/types/api-key";

export const formatTime = (time: string) =>
  new Date(time).toLocaleString("zh-CN", { hour12: false });

export const KeyIdentifier = ({ item }: { item: IApiKeyUsage }) => (
  <div className="flex flex-wrap items-baseline gap-x-2 font-mono text-xs break-all">
    {item.keyHint && <span>{item.keyHint}</span>}
    <span className="text-slate-500">ID {item.id}</span>
  </div>
);

export const KeyUsage = ({ item }: { item: IApiKeyUsage }) => (
  <div className="text-sm tabular-nums">
    <div>{item.allowedCount.toLocaleString("zh-CN")} 次放行</div>
    <div className="text-xs text-slate-500">
      {item.lastAllowedAt
        ? `最近 ${formatTime(item.lastAllowedAt)}`
        : "暂无放行记录"}
    </div>
  </div>
);
