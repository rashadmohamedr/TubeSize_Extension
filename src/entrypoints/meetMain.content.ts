import { defineContentScript } from "wxt/sandbox";

type Tier = "transport" | "candidate-pair" | "rtp";

const MEET_CODE_RE = /^\/([a-z]{3}-[a-z]{4}-[a-z]{3})(?:\/|$)/i;
const SOURCE = "tubesize-meet-usage";
const POLL_MS = 5000;

function getMeetCode(): string | null {
  return location.pathname.match(MEET_CODE_RE)?.[1]?.toLowerCase() ?? null;
}

function readTotals(stats: RTCStatsReport, tier: Tier | null) {
  let transportSent = 0, transportRecv = 0, hasTransport = false;
  let pairSent = 0, pairRecv = 0, hasPair = false;
  let rtpSent = 0, rtpRecv = 0, hasRtp = false;

  stats.forEach((r: any) => {
    if (r.type === "transport") {
      hasTransport = true;
      transportSent += r.bytesSent ?? 0;
      transportRecv += r.bytesReceived ?? 0;
    } else if (
      r.type === "candidate-pair" &&
      (r.nominated || r.selected || r.state === "succeeded")
    ) {
      if (!hasPair || r.nominated || r.selected) {
        hasPair = true;
        pairSent = r.bytesSent ?? 0;
        pairRecv = r.bytesReceived ?? 0;
      }
    } else if (r.type === "inbound-rtp") {
      hasRtp = true;
      rtpRecv += r.bytesReceived ?? 0;
    } else if (r.type === "outbound-rtp") {
      hasRtp = true;
      rtpSent += r.bytesSent ?? 0;
    }
  });

  const pick = (t: Tier) => {
    if (t === "transport" && hasTransport) return { tier: t, sent: transportSent, recv: transportRecv };
    if (t === "candidate-pair" && hasPair) return { tier: t, sent: pairSent, recv: pairRecv };
    if (t === "rtp" && hasRtp) return { tier: t, sent: rtpSent, recv: rtpRecv };
    return null;
  };

  if (tier) return pick(tier);
  return pick("transport") ?? pick("candidate-pair") ?? pick("rtp");
}

export default defineContentScript({
  matches: ["https://meet.google.com/*"],
  world: "MAIN",
  runAt: "document_start",
  allFrames: true,
  main() {
    const g = window as any;
    if (g.__tubeSizeMeetPatched) return;
    g.__tubeSizeMeetPatched = true;

    const OriginalPC = window.RTCPeerConnection;
    if (!OriginalPC) return;

    const sessionId = crypto.randomUUID();
    const peers = new Set<RTCPeerConnection>();
    const state = new WeakMap<
      RTCPeerConnection,
      { tier: Tier | null; sent: number; recv: number; startedAt: number }
    >();

    const post = (meetingCode: string, startedAt: number, deltaSent: number, deltaRecv: number) => {
      window.postMessage(
        {
          source: SOURCE,
          sessionId,
          meetingCode,
          url: `https://meet.google.com/${meetingCode}`,
          startedAt,
          endedAt: Date.now(),
          deltaSent,
          deltaRecv,
        },
        window.location.origin,
      );
    };

    const flush = async () => {
      const meetingCode = getMeetCode();
      if (!meetingCode) return;

      for (const pc of peers) {
        const s = state.get(pc);
        if (!s) continue;
        try {
          const stats = await pc.getStats();
          const cur = readTotals(stats, s.tier);
          if (!cur) continue;
          if (!s.tier && (cur.sent > 0 || cur.recv > 0)) s.tier = cur.tier;

          const deltaSent = Math.max(0, cur.sent - s.sent);
          const deltaRecv = Math.max(0, cur.recv - s.recv);
          s.sent = cur.sent;
          s.recv = cur.recv;

          if (deltaSent > 0 || deltaRecv > 0) {
            post(meetingCode, s.startedAt, deltaSent, deltaRecv);
          }
        } catch {
          // peer closed mid-poll
        }
        if (pc.connectionState === "closed") peers.delete(pc);
      }
    };

    const PatchedPC = function (this: RTCPeerConnection, config?: RTCConfiguration) {
      const pc = new OriginalPC(config);
      peers.add(pc);
      state.set(pc, { tier: null, sent: 0, recv: 0, startedAt: Date.now() });
      pc.addEventListener("connectionstatechange", () => {
        if (pc.connectionState === "disconnected" || pc.connectionState === "closed" || pc.connectionState === "failed") {
          void flush();
        }
      });
      return pc;
    } as unknown as typeof RTCPeerConnection;

    PatchedPC.prototype = OriginalPC.prototype;
    Object.setPrototypeOf(PatchedPC, OriginalPC);
    window.RTCPeerConnection = PatchedPC;

    setInterval(() => void flush(), POLL_MS);
    window.addEventListener("pagehide", () => void flush());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") void flush();
    });
  },
});
