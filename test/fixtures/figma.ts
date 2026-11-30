// Hand-written Figma REST responses for one fictional file. Shapes follow the
// documented API (see src/figma/types.ts); names and people are made up.
//
// Covers every pin type the enrichment handles, so a change to threading,
// sorting, enrichment or formatting shows up in the tool-output snapshots:
//   #1  pinned to a node (FrameOffset), open, 2 replies stored out of order, reactions
//   #2  bare canvas coordinates (Vector) -> target inferred by hit-test
//   #3  resolved, with a reply
//   #4  pinned to a node that no longer exists in the tree
//   #5  no pin at all (client_meta null)
//   #10 pinned region on a node (FrameOffsetRegion), multi-line message;
//       order_id 10 checks numeric (not string) pin sorting

import type { Comment, FileResponse } from "../../src/figma/types.js";

export const FILE_KEY = "FixtureKey123"; // gitleaks:allow (fake Figma file key, not a secret)
export const FILE_URL = `https://www.figma.com/design/${FILE_KEY}/Checkout-flow?node-id=1-3&m=dev`;

/** Host the fake images API points rendered-image URLs at. */
export const IMAGE_HOST = "https://figma-renders.test";
/** A node the images API renders to null (as Figma does for invisible nodes). */
export const NULL_RENDER_NODE = "1:4";

const anna = { id: "u1", handle: "anna", img_url: "https://example.test/anna.png" };
const petr = { id: "u2", handle: "petr", img_url: "https://example.test/petr.png" };
const jan = { id: "u3", handle: "jan", img_url: "https://example.test/jan.png" };

export const fileTree: FileResponse = {
  name: "Checkout flow",
  document: {
    id: "0:0",
    name: "Document",
    type: "DOCUMENT",
    children: [
      {
        id: "0:1",
        name: "Checkout",
        type: "CANVAS",
        children: [
          {
            id: "1:1",
            name: "Cart",
            type: "FRAME",
            absoluteBoundingBox: { x: 0, y: 0, width: 400, height: 800 },
            children: [
              {
                id: "1:2",
                name: "Header",
                type: "FRAME",
                absoluteBoundingBox: { x: 0, y: 0, width: 400, height: 80 },
              },
              {
                id: "1:3",
                name: "CTA Button",
                type: "INSTANCE",
                absoluteBoundingBox: { x: 40, y: 700, width: 200, height: 60 },
              },
              {
                id: "1:4",
                name: "Hidden badge",
                type: "FRAME",
                visible: false,
                absoluteBoundingBox: { x: 300, y: 20, width: 40, height: 40 },
              },
            ],
          },
          {
            id: "2:1",
            name: "Payment",
            type: "FRAME",
            absoluteBoundingBox: { x: 500, y: 0, width: 400, height: 800 },
            children: [
              {
                id: "2:2",
                name: "Card form",
                type: "FRAME",
                absoluteBoundingBox: { x: 520, y: 100, width: 360, height: 300 },
              },
            ],
          },
        ],
      },
    ],
  },
};

// Deliberately not in display order: the server must thread and sort them.
export const comments: Comment[] = [
  {
    id: "102",
    file_key: FILE_KEY,
    parent_id: "101",
    user: petr,
    created_at: "2026-11-03T09:00:00Z",
    resolved_at: null,
    order_id: null,
    message: "Agreed, 56px tall?",
    reactions: [],
    client_meta: null,
  },
  {
    id: "601",
    file_key: FILE_KEY,
    parent_id: "",
    user: jan,
    created_at: "2026-11-06T10:00:00Z",
    resolved_at: null,
    order_id: "10",
    message: "Spacing:\n- top 24\n- bottom 32",
    reactions: [],
    client_meta: {
      node_id: "2:1",
      node_offset: { x: 10, y: 10 },
      region_width: 100,
      region_height: 40,
    },
  },
  {
    id: "101",
    file_key: FILE_KEY,
    parent_id: "",
    user: anna,
    created_at: "2026-11-01T08:00:00Z",
    resolved_at: null,
    order_id: "1",
    message: "Make the CTA bigger",
    reactions: [
      { user: petr, emoji: ":+1:", created_at: "2026-11-01T08:10:00Z" },
      { user: jan, emoji: ":+1:", created_at: "2026-11-01T08:11:00Z" },
      { user: anna, emoji: ":eyes:", created_at: "2026-11-01T08:12:00Z" },
    ],
    client_meta: { node_id: "1:3", node_offset: { x: 12, y: 8 } },
  },
  {
    id: "103",
    file_key: FILE_KEY,
    parent_id: "101",
    user: jan,
    created_at: "2026-11-02T09:00:00Z",
    resolved_at: null,
    order_id: null,
    message: "Use the primary size from the DS",
    reactions: [],
    client_meta: null,
  },
  {
    id: "201",
    file_key: FILE_KEY,
    parent_id: "",
    user: petr,
    created_at: "2026-11-02T12:00:00Z",
    resolved_at: null,
    order_id: "2",
    message: "Label alignment is off here",
    reactions: [],
    client_meta: { x: 600, y: 200 },
  },
  {
    id: "301",
    file_key: FILE_KEY,
    parent_id: "",
    user: anna,
    created_at: "2026-11-03T12:00:00Z",
    resolved_at: "2026-11-05T15:30:00Z",
    order_id: "3",
    message: "Logo too small",
    reactions: [],
    client_meta: { node_id: "1:2", node_offset: { x: 0, y: 0 } },
  },
  {
    id: "302",
    file_key: FILE_KEY,
    parent_id: "301",
    user: jan,
    created_at: "2026-11-04T08:00:00Z",
    resolved_at: null,
    order_id: null,
    message: "Fixed in v2",
    reactions: [],
    client_meta: null,
  },
  {
    id: "401",
    file_key: FILE_KEY,
    parent_id: "",
    user: petr,
    created_at: "2026-11-04T12:00:00Z",
    resolved_at: null,
    order_id: "4",
    message: "Is this still needed?",
    reactions: [],
    client_meta: { node_id: "9:99", node_offset: { x: 0, y: 0 } },
  },
  {
    id: "501",
    file_key: FILE_KEY,
    parent_id: "",
    user: anna,
    created_at: "2026-11-05T12:00:00Z",
    resolved_at: null,
    order_id: "5",
    message: "General: use the brand font everywhere",
    reactions: [],
    client_meta: null,
  },
];
