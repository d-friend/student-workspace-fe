import type { WorkspaceDoc } from "@/shared/api/types";
import callout from "./callout.json";
import custom from "./custom.json";
import example from "./example.json";
import geometry from "./geometry.json";
import graph from "./graph.json";
import heading from "./heading.json";
import image from "./image.json";
import learn_derivative from "./learn-derivative.json";
import learn_history_no_sim from "./learn-history-no-sim.json";
import learn_history from "./learn-history.json";
import math from "./math.json";
import mobile_sim from "./mobile-sim.json";
import problem from "./problem.json";
import quiz from "./quiz.json";
import solve_multipart from "./solve-multipart.json";
import solve_patrol_boat_figure from "./solve-patrol-boat-figure.json";
import solve_patrol_boat_v4 from "./solve-patrol-boat-v4.json";
import solve_patrol_boat from "./solve-patrol-boat.json";
import solve_tangent from "./solve-tangent.json";
import solve_proof from "./solve-proof.json";
import solve_self from "./solve-self.json";
import steps from "./steps.json";
import steps_scaffold from "./steps-scaffold.json";
import text from "./text.json";

// JSON imports widen literals ("learn" becomes string), so the cast is unchecked here; fixtures.test.ts enforces the schema rules.
const raw: Record<string, unknown> = {
  "callout.json": callout,
  "custom.json": custom,
  "example.json": example,
  "geometry.json": geometry,
  "graph.json": graph,
  "heading.json": heading,
  "image.json": image,
  "learn-derivative.json": learn_derivative,
  "learn-history-no-sim.json": learn_history_no_sim,
  "learn-history.json": learn_history,
  "math.json": math,
  "mobile-sim.json": mobile_sim,
  "problem.json": problem,
  "quiz.json": quiz,
  "solve-multipart.json": solve_multipart,
  "solve-patrol-boat-figure.json": solve_patrol_boat_figure,
  "solve-patrol-boat-v4.json": solve_patrol_boat_v4,
  "solve-patrol-boat.json": solve_patrol_boat,
  "solve-tangent.json": solve_tangent,
  "solve-proof.json": solve_proof,
  "solve-self.json": solve_self,
  "steps-scaffold.json": steps_scaffold,
  "steps.json": steps,
  "text.json": text,
};

export const fixtures = raw as Record<string, WorkspaceDoc>;
