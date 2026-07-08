import { NextResponse } from "next/server";
import { withRBAC, type RouteContext } from "@/lib/server/api-handler";
import {
  ConnectorSetupSchema,
  setupConnector,
  ConnectorSetupValidationError,
} from "@/lib/server/connector-setup-service";

export const POST = withRBAC(
  async (req, ctx, routeContext: RouteContext<{ id: string }>) => {
    const { id } = await routeContext.params;
    const body = ConnectorSetupSchema.parse(await req.json());

    try {
      const result = await setupConnector({
        connectorId: id,
        workspaceId: ctx.workspaceId,
        role: ctx.role,
        body,
      });
      return NextResponse.json(result);
    } catch (error) {
      if (error instanceof ConnectorSetupValidationError) {
        return NextResponse.json({ error: error.message }, { status: error.status });
      }
      throw error;
    }
  },
  "MEMBER"
);
