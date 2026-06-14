#!/usr/bin/env python3
"""
FPV COMBAT — Python AI Brain
============================

Autonomous flight controller + friend-or-foe (IFF) classifier for the
FPV COMBAT simulator. Runs as a local WebSocket server; the browser game
streams sensor-level state (~20 Hz) and this brain returns steering and
weapons commands.

The game NEVER sends ground-truth labels. Each contact arrives only as
noisy sensor features:

    hue            emitter hue   (hostiles ~0.00 red, friendlies ~0.33 green)
    rf             RF signature  (hostiles ~0.80,     friendlies ~0.30)
    speed          |velocity|    (hostiles maneuver harder)
    approach_rate  closing speed toward the player (hostiles converge)

A logistic-regression classifier (pure numpy, trained on synthetic data at
startup) infers hostile vs friendly from those features. The flight
controller then runs lead pursuit on the nearest classified hostile,
orbits at standoff range, dodges incoming bolts, respects arena bounds,
and masks weapons release whenever a classified friendly drifts into the
firing cone.

Usage:
    python3 -m venv venv
    source venv/bin/activate          # Windows: venv\\Scripts\\activate
    pip install -r requirements.txt
    python autopilot_brain.py

Then in the game: enter mission mode and press T. The HUD switches to
AUTO·AI LINK when this brain is in control.
"""

from __future__ import annotations

import asyncio
import json
import math

import numpy as np
import websockets

HOST = "localhost"
PORT = 8765

BOLT_SPEED = 15.0       # player bolt speed in the game (units/s)
STANDOFF = 5.0          # preferred engagement range
MAX_FIRE_RANGE = 9.0
FIRE_CONE = 0.12        # rad — alignment required for weapons release
FRIENDLY_MASK_CONE = 0.18  # rad — hold fire if a friendly is inside this cone

# =============================================================================
# IFF classifier — logistic regression on synthetic sensor data (pure numpy)
# =============================================================================


def _synth_contacts(n: int, rng: np.random.Generator) -> tuple[np.ndarray, np.ndarray]:
    """Generate labeled synthetic sensor readings matching the game's
    emitter/RF/kinematic distributions (label 1 = hostile)."""
    half = n // 2

    # Hostiles: red-ish hue, hot RF, faster, closing on the player
    hostile = np.column_stack(
        [
            np.clip(rng.normal(0.02, 0.03, half), 0, 1),   # hue
            rng.normal(0.80, 0.10, half),                  # rf
            np.abs(rng.normal(1.25, 0.35, half)),          # speed
            rng.normal(0.9, 0.5, half),                    # approach rate
        ]
    )
    # Friendlies: green hue, quiet RF, slower, ~zero approach rate
    friendly = np.column_stack(
        [
            rng.normal(0.33, 0.03, half),
            rng.normal(0.30, 0.10, half),
            np.abs(rng.normal(0.70, 0.25, half)),
            rng.normal(0.0, 0.4, half),
        ]
    )
    X = np.vstack([hostile, friendly])
    y = np.concatenate([np.ones(half), np.zeros(half)])
    idx = rng.permutation(n if n % 2 == 0 else n - 1)
    return X[idx], y[idx]


class IFFClassifier:
    """Logistic regression trained with batch gradient descent at startup."""

    def __init__(self, seed: int = 7) -> None:
        rng = np.random.default_rng(seed)
        X, y = _synth_contacts(4000, rng)
        self.mu = X.mean(axis=0)
        self.sigma = X.std(axis=0) + 1e-9
        Xn = (X - self.mu) / self.sigma
        Xb = np.column_stack([np.ones(len(Xn)), Xn])

        w = np.zeros(Xb.shape[1])
        lr = 0.5
        for _ in range(2000):
            p = 1.0 / (1.0 + np.exp(-Xb @ w))
            w -= lr * (Xb.T @ (p - y)) / len(y)
        self.w = w

        # Report holdout accuracy so you can see the model is real
        Xt, yt = _synth_contacts(1000, np.random.default_rng(seed + 1))
        acc = float(np.mean((self.predict_proba(Xt) > 0.5) == yt))
        print(f"[IFF] classifier trained · holdout accuracy {acc * 100:.1f}%")
        print(f"[IFF] weights (bias, hue, rf, speed, approach): "
              + np.array2string(w, precision=2))

    def predict_proba(self, X: np.ndarray) -> np.ndarray:
        Xn = (np.atleast_2d(X) - self.mu) / self.sigma
        Xb = np.column_stack([np.ones(len(Xn)), Xn])
        return 1.0 / (1.0 + np.exp(-Xb @ self.w))

    def classify(self, features: np.ndarray) -> tuple[str, float]:
        p = float(self.predict_proba(features)[0])
        return ("hostile" if p > 0.5 else "friendly"), p


# =============================================================================
# Flight controller
# =============================================================================


def wrap_pi(a: float) -> float:
    return math.atan2(math.sin(a), math.cos(a))


class FlightController:
    def __init__(self, classifier: IFFClassifier) -> None:
        self.iff = classifier
        self.orbit_sign: dict[int, int] = {}

    def step(self, state: dict) -> dict:
        p = np.array(state["player"]["pos"], dtype=float)
        pvel = np.array(state["player"]["vel"], dtype=float)
        yaw = float(state["player"]["yaw"])
        fwd = np.array([-math.sin(yaw), 0.0, -math.cos(yaw)])
        right = np.array([-fwd[2], 0.0, fwd[0]])

        # --- Classify every contact from its sensor features ----------------
        iff: dict[str, str] = {}
        classified: list[dict] = []
        for c in state.get("contacts", []):
            cpos = np.array(c["pos"], dtype=float)
            cvel = np.array(c["vel"], dtype=float)
            rel = p - cpos
            dist = float(np.linalg.norm(rel)) or 1e-9
            approach = float(np.dot(rel / dist, cvel - pvel))
            feats = np.array([c["hue"], c["rf"], float(np.linalg.norm(cvel)), approach])
            label, conf = self.iff.classify(feats)
            iff[str(c["id"])] = label
            classified.append(
                {"id": c["id"], "pos": cpos, "vel": cvel, "dist": dist,
                 "label": label, "conf": conf}
            )

        cmd = {
            "type": "cmd",
            "yawRate": 0.0,
            "move": [0.0, 0.0, 0.0],
            "fire": False,
            "targetId": None,
            "iff": iff,
        }

        hostiles = [c for c in classified if c["label"] == "hostile"]
        if not hostiles:
            return cmd

        # --- Target: nearest hostile, weighted slightly by confidence --------
        target = min(hostiles, key=lambda c: c["dist"] * (1.1 - 0.2 * c["conf"]))
        cmd["targetId"] = int(target["id"])
        dist = target["dist"]

        # --- Lead pursuit: aim where the target will be ------------------------
        lead = target["pos"] + target["vel"] * (dist / BOLT_SPEED)
        to_lead = lead - p
        desired_yaw = math.atan2(-to_lead[0], -to_lead[2])
        err = wrap_pi(desired_yaw - yaw)
        cmd["yawRate"] = max(-2.2, min(2.2, err * 2.6))

        fwd_cmd = max(-1.0, min(1.0, (dist - STANDOFF) * 0.5)) if abs(err) < 0.7 else 0.15
        sign = self.orbit_sign.setdefault(int(target["id"]), 1)
        strafe = 0.8 * sign if dist < 6.5 else 0.0
        vert = max(-1.0, min(1.0, (float(target["pos"][1]) - float(p[1])) * 1.4))

        # --- Bolt evasion -------------------------------------------------------
        for b in state.get("hostileBolts", []):
            bp = np.array(b["pos"], dtype=float)
            bv = np.array(b["vel"], dtype=float)
            rel = p - bp
            d = float(np.linalg.norm(rel))
            if d < 3.0 and d > 1e-6:
                closing = float(np.dot(rel / d, bv / (np.linalg.norm(bv) + 1e-9)))
                if closing > 0.85:
                    dodge = np.cross(bv, np.array([0.0, 1.0, 0.0]))
                    sign = 1 if float(np.dot(dodge, right)) > 0 else -1
                    self.orbit_sign[int(target["id"])] = sign
                    strafe = float(sign)
                    break

        # --- Arena bounds ---------------------------------------------------
        margin = float(state["arena"]["xz"]) - 1.5
        if abs(p[0]) > margin or abs(p[2]) > margin:
            inward = -p.copy()
            inward[1] = 0.0
            n = np.linalg.norm(inward)
            if n > 1e-6:
                inward /= n
                fwd_cmd = max(-1.0, min(1.0, float(np.dot(inward, fwd)) * 1.5))
                strafe = max(-1.0, min(1.0, float(np.dot(inward, right)) * 1.5))

        cmd["move"] = [fwd_cmd, strafe, vert]

        # --- Weapons release: aligned, in range, no friendly in the cone -------
        if abs(err) < FIRE_CONE and dist < MAX_FIRE_RANGE:
            masked = False
            for c in classified:
                if c["label"] != "friendly":
                    continue
                to_c = c["pos"] - p
                d_c = float(np.linalg.norm(to_c))
                if d_c < dist + 0.5 and d_c > 1e-6:
                    cos_a = float(np.dot(to_c / d_c, fwd))
                    if math.acos(max(-1.0, min(1.0, cos_a))) < FRIENDLY_MASK_CONE:
                        masked = True
                        break
            cmd["fire"] = not masked
        return cmd


# =============================================================================
# WebSocket server
# =============================================================================


async def handler(ws) -> None:
    print(f"[LINK] game connected: {ws.remote_address}")
    controller = FlightController(CLASSIFIER)
    try:
        async for message in ws:
            try:
                state = json.loads(message)
            except json.JSONDecodeError:
                continue
            if state.get("type") != "state":
                continue
            await ws.send(json.dumps(controller.step(state)))
    except websockets.ConnectionClosed:
        pass
    finally:
        print("[LINK] game disconnected")


async def main() -> None:
    print(f"[BRAIN] FPV COMBAT AI brain listening on ws://{HOST}:{PORT}")
    print("[BRAIN] enter mission mode in the game and press T to link")
    async with websockets.serve(handler, HOST, PORT):
        await asyncio.Future()


CLASSIFIER = IFFClassifier()

if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print("\n[BRAIN] shutdown")
