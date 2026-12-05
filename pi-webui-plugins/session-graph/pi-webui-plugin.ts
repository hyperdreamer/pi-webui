import type { ActivityRailContext, PiWebUiPlugin } from "@hyperdreamer/pi-webui/plugin-api";
import { defineSessionLinkedGraphElement } from "./linkedGraphElement.js";

const plugin: PiWebUiPlugin = {
  apiVersion: 1,
  name: "Session Graph",
  activate: ({ html, svg, capabilities }) => {
    if (capabilities?.sessionLinks !== true) return { contributions: {} };
    defineSessionLinkedGraphElement();
    return {
      contributions: {
        activityRailItems: [{
          id: "session.graph",
          title: "Progress graph",
          badgeLabel: "progress graph available",
          icon: svg`<svg data-icon="graph" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 19V5m0 14h16M7 16l3-4 3 2 4-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path></svg>`,
          visible: (context) => context.state.selectedSession !== undefined && context.sessionLinks !== undefined && context.state.projectManagerSkillInstalled === true,
          badge: (context) => context.sessionGraphResolution?.status === "ready" && context.sessionGraphResolution.resolution?.status === "ready"
            ? html`<span class="activity-rail-availability-dot" aria-hidden="true"></span>`
            : undefined,
          render: (context: ActivityRailContext) => html`<session-linked-graph .context=${context}></session-linked-graph>`,
        }],
      },
    };
  },
};

export default plugin;
