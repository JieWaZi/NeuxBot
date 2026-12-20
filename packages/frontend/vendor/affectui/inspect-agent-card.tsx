// affectUI Inspect Agent Card — resource metadata and localized labels replace the sample run.
import type { ReactNode } from "react";
import { InspectScene } from "./inspect-scene";

export type InspectCard = {
  name: string;
  detail: string;
  avatar: ReactNode;
  badge: ReactNode;
  tools: ReactNode[];
  task: string;
  item: string;
  extra: string;
};

type Labels = readonly [string, string, string];
/** One card – the main one carries the rows the selection walks through */
function AgentCard({ agent: a, labels, main }: { agent: InspectCard; labels: Labels; main?: boolean }) {
  const row = (name: string, order: number) => (main ? { "data-row": name, "data-order": order } : {});
  return (
    <div className="ui-iac__card" data-card="" data-main={main ? "" : undefined}>
      <div className="ui-iac__top" {...row(labels[0], 0)}>
        <span className="ui-iac__avatar">{a.avatar}</span>
        <span className="ui-iac__who">
          <span className="ui-iac__name">{a.name}</span>
          {a.detail && <span className="ui-iac__model">{a.detail}</span>}
        </span>
        <span className="ui-iac__status">{a.badge}</span>
      </div>
      <p className="ui-iac__task" {...row(labels[1], 1)}>
        {a.tools && a.tools.length > 0 && (
          <span className="ui-iac__tools">
            {a.tools.slice(0, 3).map((t, i) => (
              <span key={i} className="ui-iac__tool">
                {t}
              </span>
            ))}
          </span>
        )}
        {a.task}
      </p>
      <div className="ui-iac__meta" {...row(labels[2], 2)}>
        <span className="ui-iac__item">
          {a.item}
          {a.extra && <span className="ui-iac__detail"> · {a.extra}</span>}
        </span>
      </div>
    </div>
  );
}

export function InspectAgentCard({ card, above, labels, playing }: {
  card: InspectCard;
  above: InspectCard;
  labels: Labels;
  playing: boolean;
}) {
  return (
    <InspectScene playing={playing} above={<AgentCard agent={above} labels={labels} />}>
      <AgentCard agent={card} labels={labels} main />
    </InspectScene>
  );
}
