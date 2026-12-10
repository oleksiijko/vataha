import {
  addRoomMemberSchema,
  idSchema,
  newRoomSchema,
  pauseRoomSchema,
  postRoomMessageSchema,
  roomMessagesQuerySchema,
} from "@shared/contracts";
import {
  HttpError,
  json,
  type RouteContext,
  type RouteModule,
  readBody,
  readQuery,
} from "../http/server";
import type { Rooms } from "./rooms";

function roomId(ctx: RouteContext): string {
  const id = idSchema.safeParse(ctx.params.id);
  if (!id.success) throw new HttpError(404, "There is no such room. It may have been deleted.");
  return id.data;
}

/** The Rooms routes of section 12. */
export function roomRoutes(deps: { rooms: Rooms }): RouteModule {
  const { rooms } = deps;
  return [
    { method: "GET", path: "/api/rooms", handler: () => json(rooms.list()) },
    {
      method: "POST",
      path: "/api/rooms",
      handler: async ({ req }) =>
        json(rooms.createWithMembers(await readBody(req, newRoomSchema)), 201),
    },
    {
      method: "GET",
      path: "/api/rooms/:id/messages",
      handler: (ctx) =>
        json(rooms.messages(roomId(ctx), readQuery(ctx.url, roomMessagesQuerySchema))),
    },
    {
      method: "POST",
      path: "/api/rooms/:id/messages",
      handler: async (ctx) => {
        const id = roomId(ctx);
        const { text } = await readBody(ctx.req, postRoomMessageSchema);
        return json(rooms.postFromUser(id, text), 201);
      },
    },
    {
      method: "POST",
      path: "/api/rooms/:id/members",
      handler: async (ctx) => {
        const id = roomId(ctx);
        const { taskId, handle } = await readBody(ctx.req, addRoomMemberSchema);
        return json(rooms.addMember(id, taskId, handle), 201);
      },
    },
    {
      method: "POST",
      path: "/api/rooms/:id/pause",
      handler: async (ctx) => {
        const id = roomId(ctx);
        const { reason } = await readBody(ctx.req, pauseRoomSchema);
        rooms.pause(id, reason || "Paused by the user.", "user");
        return json(rooms.get(id));
      },
    },
    {
      method: "POST",
      path: "/api/rooms/:id/resume",
      handler: (ctx) => {
        const id = roomId(ctx);
        rooms.resume(id);
        return json(rooms.get(id));
      },
    },
  ];
}
