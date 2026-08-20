# Aibaji Business Auditor Requirements

Version: 1.0.0

The first release consumes one immutable, content-addressed evidence bundle and reconstructs the affected workflow set, explicitly unchanged workflows, Tool319 production-versus-draft state, and the acceptance matrix.

It must keep draft, trial, publish, production graph readback, task outcome, and video outcome as independent gates. Missing runtime or visual evidence must remain `not_verified`.

The Agent has no production query path in Eval, no external network, no arbitrary file access, no workflow write authority, no trial authority, and no publish authority.
