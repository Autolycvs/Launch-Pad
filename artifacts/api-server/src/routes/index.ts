import { Router, type IRouter } from "express";
import healthRouter from "./health";
import dashboardRouter from "./dashboard";
import venturesRouter from "./ventures";
import agentsRouter from "./agents";
import memoryRouter from "./memory";
import timelineRouter from "./timeline";
import integrationsRouter from "./integrations";
import blueprintsRouter from "./blueprints";

const router: IRouter = Router();

router.use(healthRouter);
router.use(dashboardRouter);
router.use(venturesRouter);
router.use(agentsRouter);
router.use(memoryRouter);
router.use(timelineRouter);
router.use(integrationsRouter);
router.use(blueprintsRouter);

export default router;
