"use strict";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function mountCommercialDriver(app, db, env = process.env) {
  app.post("/api/motorista/ofertas/:id/aceitar", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (env.NAVE_COMMERCIAL_DRIVER_ACCEPTANCE !== "true" || !db) return res.sendStatus(404);
    const token = /^Bearer ([^\s]{1,4096})$/i.exec(req.get("authorization") || "")?.[1];
    if (!token) return res.sendStatus(401);
    if (!UUID.test(req.params.id) || typeof req.body?.vehicleId !== "string" ||
        !UUID.test(req.body.vehicleId)) return res.sendStatus(400);
    try {
      const auth = await db.auth.getUser(token);
      if (auth.error || !auth.data?.user?.id || auth.data.user.is_anonymous) {
        const status = auth.error?.status;
        return res.sendStatus(status && (status >= 500 || status === 429) ? 503 : 401);
      }
      const {data, error} = await db.rpc("nave_accept_commercial_offer", {
        p_offer_id: req.params.id,
        p_driver_id: auth.data.user.id,
        p_vehicle_id: req.body.vehicleId,
      }).abortSignal(AbortSignal.timeout(8000));
      if (error) {
        console.error("NAVE commercial acceptance unavailable");
        return res.sendStatus(503);
      }
      if (!data) return res.status(409).json({error:"Oferta indisponível ou cadastro não aprovado."});
      return res.json({rideId:data, status:"accepted"});
    } catch {
      console.error("NAVE commercial acceptance unavailable");
      return res.sendStatus(503);
    }
  });
}

module.exports = { mountCommercialDriver };
