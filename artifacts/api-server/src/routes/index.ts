import { Router, type IRouter } from "express";
import { requireAuth } from "../middlewares/requireAuth";
import healthRouter from "./health";
import authRouter from "./auth";
import dashboardRouter from "./dashboard";
import initRouter from "./init";
import venturesRouter from "./ventures";
import agentsRouter from "./agents";
import memoryRouter from "./memory";
import timelineRouter from "./timeline";
import integrationsRouter from "./integrations";
import blueprintsRouter from "./blueprints";

const router: IRouter = Router();

router.use(healthRouter);
router.use(authRouter);

router.use(requireAuth);

router.use(dashboardRouter);
router.use(initRouter);
router.use(venturesRouter);
router.use(agentsRouter);
router.use(memoryRouter);
router.use(timelineRouter);
router.use(integrationsRouter);
router.use(blueprintsRouter);

export default router;
