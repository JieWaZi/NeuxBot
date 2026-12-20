// affectUI Inspect Composer — localized workflow composer, with host icons and no sample accounts.
import { ArrowUp, ChevronDown, Folder, ListTree, Plus, Settings2, Users, Workflow } from "lucide-react";
import { InspectScene } from "./inspect-scene";

type Copy = {
  message: string;
  mode: string;
  scope: string;
  members: string;
  labels: readonly [string, string, string];
};

/** One composer – the main one carries the message and toolbar rows, the one above its footer */
function Composer({ copy, main }: { copy: Copy; main?: boolean }) {
  const { message, mode, scope, members, labels } = copy;
  return (
    <div className="ui-icp__body" data-card="" data-main={main ? "" : undefined}>
      <div className="ui-icp__write">
        <div className="ui-icp__field" {...(main ? { "data-row": labels[0], "data-order": 0 } : {})}>
          <span className="ui-icp__message">{message}</span>
        </div>
        <div className="ui-icp__tools" {...(main ? { "data-row": labels[1], "data-order": 1 } : {})}>
          <span className="ui-icp__group">
            <span className="ui-icp__icon">
              <Plus />
            </span>
            <span className="ui-icp__approval">
              <span className="ui-icp__approval-icon">
                <Workflow />
              </span>
              {mode}
              <span className="ui-icp__chevron">
                <ChevronDown />
              </span>
            </span>
          </span>
          <span className="ui-icp__group">
            <span className="ui-icp__icon">
              <Settings2 />
            </span>
            <span className="ui-icp__send">
              <ArrowUp />
            </span>
          </span>
        </div>
      </div>
      {/* The main composer's own footer fades out at the bottom – the one above carries the footer row */}
      <div className="ui-icp__foot" {...(!main ? { "data-row": labels[2], "data-order": 2 } : {})}>
        <span className="ui-icp__row">
          <span className="ui-icp__folder">
            <Folder />
          </span>
          {scope}
        </span>
        <span className="ui-icp__row ui-icp__row--apps">
          {members}
          <span className="ui-icp__logos">
            <Users />
            <ListTree />
          </span>
        </span>
      </div>
    </div>
  );
}

export function InspectComposer({ copy, playing }: { copy: Copy; playing: boolean }) {
  return (
    <InspectScene mirror playing={playing} above={<Composer copy={copy} />}>
      <Composer copy={copy} main />
    </InspectScene>
  );
}
