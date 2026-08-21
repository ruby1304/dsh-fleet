import { parse } from "yaml";
import { appendFile, copyFile, lstat, mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize } from "node:path";
import { gt, satisfies, valid, validRange } from "semver";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";
//#region src/host/core.ts
function isRecord$4(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function strings(value, field) {
	if (value === void 0) return void 0;
	if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item.trim().length === 0)) throw new TypeError(field + " must be an array of non-empty strings");
	return value.map((item) => item.trim());
}
function nonEmpty$2(value, field) {
	if (typeof value !== "string" || value.trim().length === 0) throw new TypeError(field + " must be a non-empty string");
	return value.trim();
}
function parseDevice(value, field) {
	if (!isRecord$4(value)) throw new TypeError(field + " must be an object");
	const assignedTo = value.assignedTo === void 0 ? void 0 : nonEmpty$2(value.assignedTo, field + ".assignedTo");
	const labels = strings(value.labels, field + ".labels");
	return {
		...assignedTo === void 0 ? {} : { assignedTo },
		class: nonEmpty$2(value.class, field + ".class"),
		channel: nonEmpty$2(value.channel, field + ".channel"),
		...labels === void 0 ? {} : { labels }
	};
}
function dependencySpec(source, revision, field) {
	if (source.includes("#")) throw new TypeError(field + " must not contain # when revision is separate");
	if (source === "link:" || source.startsWith("link:")) {
		if (revision !== void 0) throw new TypeError(field + ".revision is not allowed for link sources");
		return source;
	}
	if (source === "npm") {
		if (revision === void 0) throw new TypeError(field + ".revision is required for npm source");
		return revision;
	}
	return revision === void 0 ? source : source + "#" + revision;
}
function parsePlugin(value, index) {
	const field = "plugins[" + index + "]";
	if (!isRecord$4(value)) throw new TypeError(field + " must be an object");
	const profiles = strings(value.profiles, field + ".profiles");
	const runtimeModules = strings(value.runtimeModules, field + ".runtimeModules");
	let target;
	if (value.target !== void 0) {
		if (!isRecord$4(value.target)) throw new TypeError(field + ".target must be an object");
		const devices = strings(value.target.devices, field + ".target.devices");
		const classes = strings(value.target.classes, field + ".target.classes");
		const channels = strings(value.target.channels, field + ".target.channels");
		target = {
			...devices === void 0 ? {} : { devices },
			...classes === void 0 ? {} : { classes },
			...channels === void 0 ? {} : { channels }
		};
	}
	const id = nonEmpty$2(value.id, field + ".id");
	const hasSpec = value.spec !== void 0;
	const hasSource = value.source !== void 0 || value.revision !== void 0;
	if (hasSpec === hasSource) throw new TypeError(field + " must specify exactly one of spec or source");
	const spec = hasSpec ? nonEmpty$2(value.spec, field + ".spec") : void 0;
	const source = hasSource ? nonEmpty$2(value.source, field + ".source") : void 0;
	const revision = value.revision === void 0 ? void 0 : nonEmpty$2(value.revision, field + ".revision");
	return {
		id,
		spec: spec ?? dependencySpec(source, revision, field),
		...source === void 0 ? {} : {
			source,
			...revision === void 0 ? {} : { revision }
		},
		...profiles === void 0 ? {} : { profiles },
		...runtimeModules === void 0 ? {} : { runtimeModules },
		...target === void 0 ? {} : { target }
	};
}
function parseFleetManifest(source) {
	const raw = parse(source);
	if (!isRecord$4(raw)) throw new TypeError("fleet manifest must be an object");
	if (raw.schemaVersion !== 1) throw new TypeError("schemaVersion must equal 1");
	if (!isRecord$4(raw.team)) throw new TypeError("team must be an object");
	const teamId = nonEmpty$2(raw.team.id, "team.id");
	const teamName = raw.team.name === void 0 ? void 0 : nonEmpty$2(raw.team.name, "team.name");
	if (!isRecord$4(raw.devices)) throw new TypeError("devices must be an object");
	const devices = {};
	for (const [id, value] of Object.entries(raw.devices)) devices[nonEmpty$2(id, "device id")] = parseDevice(value, "devices." + id);
	if (!Array.isArray(raw.plugins)) throw new TypeError("plugins must be an array");
	const plugins = raw.plugins.map(parsePlugin);
	for (const plugin of plugins) if (Object.entries(devices).some(([id, device]) => device.channel === "stable" && targetsDevice$1(plugin, id, device))) {
		if (plugin.source?.startsWith("link:") || plugin.spec.startsWith("link:")) throw new TypeError("stable plugin " + JSON.stringify(plugin.id) + " must not use a link source");
		const exactSemver = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(plugin.spec);
		const exactSha = plugin.source !== "npm" && !plugin.source?.startsWith("link:") && (/^[0-9a-fA-F]{40}$/.test(plugin.revision ?? "") || /#[0-9a-fA-F]{40}$/.test(plugin.spec));
		if (!exactSemver && !exactSha) throw new TypeError("stable plugin " + JSON.stringify(plugin.id) + " must use immutable exact semver or commit SHA");
	}
	for (let i = 0; i < plugins.length; i++) for (let j = i + 1; j < plugins.length; j++) {
		if (plugins[i]?.id !== plugins[j]?.id) continue;
		const a = plugins[i];
		const b = plugins[j];
		if (Object.keys(devices).some((id) => targetsDevice$1(a, id, devices[id]) && targetsDevice$1(b, id, devices[id])) && (a.profiles === void 0 || b.profiles === void 0 || a.profiles.some((profile) => b.profiles?.includes(profile)))) throw new TypeError("duplicate plugin id " + JSON.stringify(a.id));
	}
	return {
		schemaVersion: 1,
		team: {
			id: teamId,
			...teamName === void 0 ? {} : { name: teamName }
		},
		devices,
		plugins
	};
}
function targetsDevice$1(plugin, deviceId, device) {
	const target = plugin.target;
	if (target === void 0) return true;
	if (target.devices !== void 0 && !target.devices.includes(deviceId)) return false;
	if (target.classes !== void 0 && (device === void 0 || !target.classes.includes(device.class))) return false;
	if (target.channels !== void 0 && (device === void 0 || !target.channels.includes(device.channel))) return false;
	return true;
}
function strongestPhase(entries, modules) {
	const phases = entries.filter((entry) => modules.includes(entry.moduleName)).map((entry) => entry.fiberPhase);
	if (phases.includes("failed")) return "failed";
	if (phases.includes("active")) return "active";
	if (phases.includes("loading")) return "loading";
	if (phases.includes("pending")) return "pending";
	if (phases.includes("unloading")) return "unloading";
	return null;
}
function reconcileFleet(input) {
	const device = input.manifest.devices[input.deviceId];
	const desired = input.manifest.plugins.filter((plugin) => plugin.profiles === void 0 || plugin.profiles.includes(input.profile)).filter((plugin) => targetsDevice$1(plugin, input.deviceId, device)).sort((a, b) => a.id.localeCompare(b.id));
	const plugins = desired.map((plugin) => {
		const actualSpec = input.dependencies[plugin.id];
		const runtimeModules = plugin.runtimeModules ?? [plugin.id];
		const runtimePhase = strongestPhase(input.runtime, runtimeModules);
		let state;
		if (actualSpec === void 0) state = "missing";
		else if (actualSpec !== plugin.spec) state = "spec-drift";
		else if (runtimePhase === "failed") state = "runtime-failed";
		else if (runtimePhase !== "active") state = "runtime-inactive";
		else state = "aligned";
		return {
			id: plugin.id,
			desiredSpec: plugin.spec,
			...plugin.source === void 0 ? {} : {
				desiredSource: plugin.source,
				...plugin.revision === void 0 ? {} : { desiredRevision: plugin.revision }
			},
			...actualSpec === void 0 ? {} : { actualSpec },
			runtimeModules,
			runtimePhase,
			state
		};
	});
	const desiredIds = new Set(desired.map((plugin) => plugin.id));
	const unmanaged = input.bundles.filter((id) => Object.hasOwn(input.dependencies, id)).filter((id) => !desiredIds.has(id)).sort().map((id) => ({
		id,
		actualSpec: input.dependencies[id]
	}));
	const summary = {
		desired: plugins.length,
		aligned: plugins.filter((item) => item.state === "aligned").length,
		missing: plugins.filter((item) => item.state === "missing").length,
		drifted: plugins.filter((item) => item.state === "spec-drift" || item.state === "runtime-inactive").length,
		failed: plugins.filter((item) => item.state === "runtime-failed").length,
		unmanaged: unmanaged.length
	};
	return {
		...device === void 0 ? {} : { device },
		plugins,
		unmanaged,
		summary
	};
}
//#endregion
//#region src/host/updates.ts
const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
const systemUpdateProbe = {
	async npmLatest(packageName, timeoutMs) {
		const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(packageName)}/latest`, {
			headers: { accept: "application/json" },
			credentials: "omit",
			redirect: "error",
			signal: AbortSignal.timeout(timeoutMs)
		});
		if (!response.ok) throw new Error("registry probe failed");
		const payload = await response.json();
		if (typeof payload.version !== "string" || payload.version.trim().length === 0) throw new Error("registry returned an invalid version");
		return payload.version.trim();
	},
	async githubHead(repository, timeoutMs) {
		const match = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\.git$/.exec(repository);
		if (match?.[1] === void 0 || match[2] === void 0) throw new Error("unsupported GitHub repository");
		const response = await fetch(`https://api.github.com/repos/${encodeURIComponent(match[1])}/${encodeURIComponent(match[2])}/commits?per_page=1`, {
			headers: {
				accept: "application/vnd.github+json",
				"user-agent": "dsh-fleet",
				"x-github-api-version": "2026-03-10"
			},
			credentials: "omit",
			redirect: "error",
			signal: AbortSignal.timeout(timeoutMs)
		});
		if (!response.ok) throw new Error("GitHub probe failed");
		const payload = await response.json();
		const revision = Array.isArray(payload) ? payload[0]?.sha : void 0;
		if (typeof revision !== "string" || !/^[0-9a-f]{40}$/i.test(revision)) throw new Error("GitHub returned no HEAD revision");
		return revision.toLowerCase();
	}
};
function githubDescriptor(spec) {
	const shorthand = /^github:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:#.*)?$/.exec(spec);
	const url = /^(?:git\+)?https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:#.*)?$/.exec(spec);
	const match = shorthand ?? url;
	if (match?.[1] === void 0 || match[2] === void 0) return void 0;
	const owner = match[1];
	const repositoryName = match[2].replace(/\.git$/, "");
	return {
		source: "github",
		repository: `https://github.com/${owner}/${repositoryName}.git`,
		sourceUrl: `https://github.com/${owner}/${repositoryName}`
	};
}
function describeSource(id, spec) {
	if (/^(?:link|file|workspace):/.test(spec) || spec.startsWith("/") || spec.startsWith("./") || spec.startsWith("../")) return { source: "local" };
	const github = githubDescriptor(spec);
	if (github !== void 0) return github;
	if (NPM_NAME.test(id) && (validRange(spec) !== null || /^[a-z][a-z0-9._-]*$/i.test(spec))) return {
		source: "npm",
		packageName: id,
		sourceUrl: `https://www.npmjs.com/package/${encodeURIComponent(id)}`
	};
	return { source: "unknown" };
}
function resolvedRevision(value, spec) {
	const fromLock = value?.match(/[0-9a-f]{40}/i)?.[0];
	if (fromLock !== void 0) return fromLock.toLowerCase();
	return (spec.match(/#([0-9a-f]{40})$/i)?.[1])?.toLowerCase();
}
function isAvailable(current, latest) {
	const currentSemver = valid(current);
	const latestSemver = valid(latest);
	if (currentSemver !== null && latestSemver !== null) return gt(latestSemver, currentSemver);
	return current !== latest;
}
async function readInstalledPackage(profileDir, id) {
	try {
		const raw = JSON.parse(await readFile(join(profileDir, "node_modules", id, "package.json"), "utf8"));
		if (typeof raw.version !== "string" || raw.version.trim().length === 0) return void 0;
		const registry = typeof raw.publishConfig?.registry === "string" ? raw.publishConfig.registry : void 0;
		const access = typeof raw.publishConfig?.access === "string" ? raw.publishConfig.access : void 0;
		return {
			version: raw.version.trim(),
			private: raw.private === true,
			...access === void 0 ? {} : { access },
			...registry === void 0 ? {} : { registry }
		};
	} catch {
		return;
	}
}
async function readProfile(config) {
	const profileManifest = JSON.parse(await readFile(join(config.profileDir, "package.json"), "utf8"));
	const dependencies = profileManifest.dependencies ?? {};
	const bundles = profileManifest.dsh?.profile?.bundles ?? [];
	let desired = /* @__PURE__ */ new Map();
	try {
		const result = reconcileFleet({
			manifest: parseFleetManifest(await readFile(config.manifestPath, "utf8")),
			deviceId: config.deviceId,
			profile: config.profile,
			dependencies,
			bundles,
			runtime: []
		});
		desired = new Map(result.plugins.map((plugin) => [plugin.id, plugin]));
	} catch {}
	const lockVersions = {};
	try {
		const lock = parse(await readFile(join(config.profileDir, "pnpm-lock.yaml"), "utf8"));
		for (const [id, dependency] of Object.entries(lock.importers?.["."]?.dependencies ?? {})) {
			const version = typeof dependency === "string" ? dependency : dependency.version;
			if (version !== void 0) lockVersions[id] = version;
		}
	} catch {}
	return {
		dependencies,
		bundles,
		desired,
		lockVersions
	};
}
async function checkCore(config, probe) {
	const base = {
		id: "@deepseek-ai/dsh",
		kind: "dsh",
		managed: true,
		source: "npm",
		sourceUrl: "https://www.npmjs.com/package/%40deepseek-ai%2Fdsh",
		...config.dshVersion === null ? {} : { currentVersion: config.dshVersion },
		state: "error"
	};
	if (config.dshVersion === null) return {
		...base,
		errorCode: "not-installed"
	};
	try {
		const latestVersion = await probe.npmLatest("@deepseek-ai/dsh", config.timeoutMs);
		const available = isAvailable(config.dshVersion, latestVersion);
		return {
			...base,
			latestVersion,
			state: available ? "available" : "current",
			...available ? { changeKind: "version" } : {}
		};
	} catch {
		return {
			...base,
			errorCode: "registry-unavailable"
		};
	}
}
async function checkPlugin(id, spec, managed, lockVersion, config, probe) {
	const descriptor = describeSource(id, spec);
	const installedPackage = await readInstalledPackage(config.profileDir, id);
	const currentVersion = installedPackage?.version;
	const installed = installedPackage !== void 0;
	const base = {
		id,
		kind: "plugin",
		managed,
		source: descriptor.source,
		...currentVersion === void 0 ? {} : { currentVersion },
		...descriptor.sourceUrl === void 0 ? {} : { sourceUrl: descriptor.sourceUrl },
		state: installed ? "unsupported" : "missing",
		...!installed ? { errorCode: "not-installed" } : {}
	};
	if (descriptor.source === "local") return {
		...base,
		state: installed ? "local" : "missing"
	};
	if (descriptor.source === "npm" && descriptor.packageName !== void 0) {
		if (installedPackage?.private === true || id.startsWith("@") && installedPackage?.access !== "public" || installedPackage?.registry !== void 0 && !/^https:\/\/registry\.npmjs\.org\/?$/i.test(installedPackage.registry)) return {
			...base,
			state: "unsupported",
			errorCode: "unsupported-source"
		};
		try {
			const latestVersion = await probe.npmLatest(descriptor.packageName, config.timeoutMs);
			if (currentVersion === void 0) return {
				...base,
				latestVersion
			};
			const available = isAvailable(currentVersion, latestVersion);
			return {
				...base,
				latestVersion,
				state: available ? "available" : "current",
				...available ? { changeKind: "version" } : {}
			};
		} catch {
			return {
				...base,
				state: "error",
				errorCode: "registry-unavailable"
			};
		}
	}
	if (descriptor.source === "github" && descriptor.repository !== void 0) {
		const currentRevision = resolvedRevision(lockVersion, spec);
		try {
			const latestRevision = await probe.githubHead(descriptor.repository, config.timeoutMs);
			if (!installed) return {
				...base,
				latestRevision
			};
			if (currentRevision === void 0) return {
				...base,
				latestRevision,
				state: "unsupported",
				errorCode: "unsupported-source"
			};
			return {
				...base,
				currentRevision,
				latestRevision,
				state: currentRevision === latestRevision ? "current" : "available",
				...currentRevision === latestRevision ? {} : { changeKind: "head-changed" }
			};
		} catch {
			return {
				...base,
				...currentRevision === void 0 ? {} : { currentRevision },
				state: "error",
				errorCode: "github-unavailable"
			};
		}
	}
	return {
		...base,
		state: installed ? "unsupported" : "missing",
		errorCode: installed ? "unsupported-source" : "not-installed"
	};
}
function summarize(items) {
	return {
		tracked: items.length,
		available: items.filter((item) => item.state === "available").length,
		current: items.filter((item) => item.state === "current").length,
		local: items.filter((item) => item.state === "local").length,
		missing: items.filter((item) => item.state === "missing").length,
		errors: items.filter((item) => item.state === "error").length,
		unsupported: items.filter((item) => item.state === "unsupported").length
	};
}
const STATE_ORDER = {
	available: 0,
	error: 1,
	missing: 2,
	local: 3,
	unsupported: 4,
	current: 5
};
async function mapLimit(values, limit, worker) {
	const result = new Array(values.length);
	let cursor = 0;
	async function consume() {
		while (cursor < values.length) {
			const index = cursor++;
			const value = values[index];
			if (value !== void 0) result[index] = await worker(value);
		}
	}
	await Promise.all(Array.from({ length: Math.min(limit, values.length) }, consume));
	return result;
}
async function collectFleetUpdates(config, probe = systemUpdateProbe, now = Date.now()) {
	const profile = await readProfile(config);
	const core = checkCore(config, probe);
	const desiredSpecs = new Map([...profile.desired].map(([id, plugin]) => [id, plugin.actualSpec ?? plugin.desiredSpec]));
	const plugins = await mapLimit([...new Set(profile.bundles.filter((id) => Object.hasOwn(profile.dependencies, id)))], 4, (id) => checkPlugin(id, profile.dependencies[id] ?? desiredSpecs.get(id) ?? "", profile.desired.has(id), profile.lockVersions[id], config, probe));
	plugins.sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.id.localeCompare(b.id));
	const items = [await core, ...plugins];
	return {
		checkedAt: new Date(now).toISOString(),
		refreshAfter: new Date(now + config.cacheMs).toISOString(),
		summary: summarize(items),
		items
	};
}
async function inputFingerprint(config) {
	const paths = [
		join(config.profileDir, "package.json"),
		join(config.profileDir, "pnpm-lock.yaml"),
		config.manifestPath
	];
	const parts = await Promise.all(paths.map(async (path) => {
		try {
			const metadata = await stat(path);
			return `${path}:${metadata.size}:${metadata.mtimeMs}`;
		} catch {
			return `${path}:missing`;
		}
	}));
	return [config.dshVersion ?? "unknown", ...parts].join("|");
}
function createUpdateMonitor(config, dependencies = {}) {
	const now = dependencies.now ?? Date.now;
	const probe = dependencies.probe ?? systemUpdateProbe;
	const collect = dependencies.collect ?? collectFleetUpdates;
	let cached;
	let cachedFingerprint;
	let lastAttemptAt;
	let inFlight;
	return { async get(mode = "if-stale") {
		if (!config.enabled) return {
			enabled: false,
			cached: false,
			stale: false
		};
		const currentTime = now();
		const fingerprint = await inputFingerprint(config);
		const inputsChanged = cachedFingerprint !== void 0 && cachedFingerprint !== fingerprint;
		const expired = cached !== void 0 && Date.parse(cached.refreshAfter) <= currentTime;
		const stale = inputsChanged || expired;
		const report = (snapshot, fromCache, reportStale) => ({
			enabled: true,
			cached: fromCache,
			stale: reportStale,
			...lastAttemptAt === void 0 ? {} : { lastAttemptAt: new Date(lastAttemptAt).toISOString() },
			...snapshot === void 0 ? {} : { snapshot }
		});
		if (mode === "cache") return report(cached, cached !== void 0, stale);
		if (mode === "if-stale" && cached !== void 0 && !stale) return report(cached, true, false);
		if (mode === "force" && cached !== void 0 && !stale && lastAttemptAt !== void 0 && currentTime - lastAttemptAt < 6e4) return report(cached, true, stale);
		if (inFlight === void 0) {
			lastAttemptAt = currentTime;
			inFlight = (async () => {
				const snapshot = await collect(config, probe, currentTime);
				if (await inputFingerprint(config) !== fingerprint) throw new Error("fleet inputs changed during update check");
				cached = snapshot;
				cachedFingerprint = fingerprint;
				return snapshot;
			})();
		}
		const refresh = inFlight;
		try {
			return report(await refresh, false, false);
		} finally {
			if (inFlight === refresh) inFlight = void 0;
		}
	} };
}
//#endregion
//#region src/agent/config.ts
function isRecord$3(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function nonEmpty$1(value, field) {
	if (typeof value !== "string" || value.trim().length === 0) throw new TypeError(field + " must be a non-empty string");
	return value.trim();
}
function absolutePath(value, field) {
	const path = nonEmpty$1(value, field);
	if (!isAbsolute(path) || normalize(path) !== path || path.includes("\0")) throw new TypeError(field + " must be a normalized absolute path");
	return path;
}
function boundedInt(value, field, fallback, min, max) {
	if (value === void 0) return fallback;
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) throw new TypeError(`${field} must be an integer from ${min} to ${max}`);
	return value;
}
function exactKeys(value, allowed, field) {
	const extra = Object.keys(value).filter((key) => !allowed.includes(key));
	if (extra.length > 0) throw new TypeError(field + " contains unsupported fields: " + extra.sort().join(", "));
}
function parseRestart(value) {
	if (!isRecord$3(value)) throw new TypeError("restart must be an object");
	const kind = nonEmpty$1(value.kind, "restart.kind");
	if (kind === "none") {
		exactKeys(value, ["kind"], "restart");
		return { kind: "none" };
	}
	if (kind !== "screen") throw new TypeError("restart.kind must be none or screen");
	exactKeys(value, [
		"kind",
		"screenBinary",
		"lsofBinary",
		"psBinary",
		"ownerMarkers",
		"sessionName",
		"host",
		"port"
	], "restart");
	const sessionName = nonEmpty$1(value.sessionName, "restart.sessionName");
	if (!/^[A-Za-z0-9._-]+$/.test(sessionName)) throw new TypeError("restart.sessionName contains unsupported characters");
	const host = nonEmpty$1(value.host, "restart.host");
	if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") throw new TypeError("restart.host must be loopback");
	if (!Array.isArray(value.ownerMarkers) || value.ownerMarkers.length === 0 || value.ownerMarkers.length > 8 || value.ownerMarkers.some((marker) => typeof marker !== "string" || marker.trim() !== marker || marker.length === 0 || marker.length > 240 || /[\r\n\0]/.test(marker))) throw new TypeError("restart.ownerMarkers must contain 1 to 8 fixed command fragments");
	return {
		kind: "screen",
		screenBinary: absolutePath(value.screenBinary, "restart.screenBinary"),
		lsofBinary: absolutePath(value.lsofBinary, "restart.lsofBinary"),
		psBinary: absolutePath(value.psBinary, "restart.psBinary"),
		ownerMarkers: value.ownerMarkers,
		sessionName,
		host,
		port: boundedInt(value.port, "restart.port", 0, 1024, 65535)
	};
}
function parseHealth(value) {
	if (value === void 0) return {
		timeoutMs: 45e3,
		requireFleetRpc: false
	};
	if (!isRecord$3(value)) throw new TypeError("health must be an object");
	exactKeys(value, [
		"url",
		"timeoutMs",
		"requireFleetRpc"
	], "health");
	let url;
	if (value.url !== void 0) {
		url = nonEmpty$1(value.url, "health.url");
		const parsed = new URL(url);
		if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost" && parsed.hostname !== "[::1]") throw new TypeError("health.url must be a loopback http URL");
		if (parsed.username !== "" || parsed.password !== "") throw new TypeError("health.url must not contain credentials");
	}
	const requireFleetRpc = value.requireFleetRpc ?? false;
	if (typeof requireFleetRpc !== "boolean") throw new TypeError("health.requireFleetRpc must be boolean");
	if (requireFleetRpc && url === void 0) throw new TypeError("health.requireFleetRpc needs health.url");
	return {
		...url === void 0 ? {} : { url },
		timeoutMs: boundedInt(value.timeoutMs, "health.timeoutMs", 45e3, 3e3, 12e4),
		requireFleetRpc
	};
}
function parseAgentConfig(value) {
	if (!isRecord$3(value)) throw new TypeError("agent config must be an object");
	exactKeys(value, [
		"schemaVersion",
		"deviceId",
		"manifestPath",
		"dshHome",
		"dshBinary",
		"pnpmBinary",
		"profile",
		"stateDir",
		"planTtlMs",
		"restart",
		"health"
	], "agent config");
	if (value.schemaVersion !== 1) throw new TypeError("agent config schemaVersion must equal 1");
	const profile = nonEmpty$1(value.profile, "profile");
	if (!/^[A-Za-z0-9._-]+$/.test(profile)) throw new TypeError("profile contains unsupported characters");
	return {
		schemaVersion: 1,
		deviceId: nonEmpty$1(value.deviceId, "deviceId"),
		manifestPath: absolutePath(value.manifestPath, "manifestPath"),
		dshHome: absolutePath(value.dshHome, "dshHome"),
		dshBinary: absolutePath(value.dshBinary, "dshBinary"),
		pnpmBinary: absolutePath(value.pnpmBinary, "pnpmBinary"),
		profile,
		stateDir: absolutePath(value.stateDir, "stateDir"),
		planTtlMs: boundedInt(value.planTtlMs, "planTtlMs", 6e5, 6e4, 36e5),
		restart: parseRestart(value.restart),
		health: parseHealth(value.health)
	};
}
async function readAgentConfig(path) {
	return parseAgentConfig(JSON.parse(await readFile(path, "utf8")));
}
var FleetProtocolError = class extends Error {
	code;
	constructor(code, message) {
		super(message);
		this.name = "FleetProtocolError";
		this.code = code;
	}
};
const PLAN_BODY_KEYS = [
	"protocolVersion",
	"deviceId",
	"profile",
	"manifestDigest",
	"profileHash",
	"observedDshVersion",
	"pluginId",
	"action",
	"fromSpec",
	"exactToSpec",
	"sourceKind",
	"restartRequired",
	"createdAt",
	"expiresAt"
];
const PLAN_KEYS = [
	...PLAN_BODY_KEYS,
	"planId",
	"digest"
];
const APPROVAL_KEYS = [
	"protocolVersion",
	"approvalId",
	"principalId",
	"planId",
	"planDigest",
	"deviceId",
	"profile",
	"approvedAt",
	"expiresAt"
];
function isRecord$2(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function assertExactKeys$1(value, keys, label) {
	if (!isRecord$2(value)) throw new FleetProtocolError("invalid-payload", label + " must be an object");
	const expected = new Set(keys);
	for (const key of Object.keys(value)) if (!expected.has(key)) throw new FleetProtocolError("invalid-payload", label + " contains unsupported field " + JSON.stringify(key));
	for (const key of keys) if (!Object.hasOwn(value, key)) throw new FleetProtocolError("invalid-payload", label + " is missing field " + JSON.stringify(key));
}
function assertNonEmpty(value, field) {
	if (typeof value !== "string" || value.trim().length === 0 || value !== value.trim()) throw new FleetProtocolError("invalid-payload", field + " must be a trimmed non-empty string");
}
function assertDigest$2(value, field) {
	if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) throw new FleetProtocolError("invalid-digest", field + " must be a lowercase SHA-256 digest");
}
function parseCanonicalTime(value, field) {
	if (typeof value !== "string") throw new FleetProtocolError("invalid-time", field + " must be an ISO timestamp");
	const timestamp = Date.parse(value);
	if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== value) throw new FleetProtocolError("invalid-time", field + " must be a canonical ISO timestamp");
	return timestamp;
}
function exactNpmVersion(value) {
	return valid(value) === value;
}
function exactGitHubRevision(value) {
	return /^github:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\/[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?#[0-9a-f]{40}$/.test(value);
}
function isSafeNpmPackageName(value) {
	if (value.length === 0 || value.length > 214 || value !== value.toLowerCase()) return false;
	return /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/.test(value);
}
function exactSourceKind(value) {
	if (exactNpmVersion(value)) return "npm";
	if (exactGitHubRevision(value)) return "github";
	return null;
}
function isSupportedDshVersion(value) {
	return valid(value) === value && satisfies(value, ">=0.1.0-rc.7 <0.2.0", { includePrerelease: true });
}
function validatePlanBody(value) {
	assertExactKeys$1(value, PLAN_BODY_KEYS, "plan body");
	if (value.protocolVersion !== 1) throw new FleetProtocolError("invalid-protocol", "unsupported fleet agent protocol version");
	assertNonEmpty(value.deviceId, "deviceId");
	assertNonEmpty(value.profile, "profile");
	assertDigest$2(value.manifestDigest, "manifestDigest");
	assertDigest$2(value.profileHash, "profileHash");
	assertNonEmpty(value.observedDshVersion, "observedDshVersion");
	if (!isSupportedDshVersion(value.observedDshVersion)) throw new FleetProtocolError("unsupported-dsh-version", "DSH version is outside >=0.1.0-rc.7 <0.2.0");
	assertNonEmpty(value.pluginId, "pluginId");
	if (!isSafeNpmPackageName(value.pluginId)) throw new FleetProtocolError("invalid-payload", "pluginId must be one literal lowercase npm package name");
	if (value.action !== "install" && value.action !== "update") throw new FleetProtocolError("invalid-action", "action must be install or update");
	if (value.action === "install" && value.fromSpec !== null) throw new FleetProtocolError("invalid-action", "install plans must bind fromSpec to null");
	if (value.action === "update") {
		assertNonEmpty(value.fromSpec, "fromSpec");
		if (value.fromSpec === value.exactToSpec) throw new FleetProtocolError("invalid-action", "update plans must change the dependency spec");
	}
	assertNonEmpty(value.exactToSpec, "exactToSpec");
	if (exactSourceKind(value.exactToSpec) !== value.sourceKind) throw new FleetProtocolError("unsupported-source", "exactToSpec does not match sourceKind or is mutable");
	if (value.restartRequired !== true) throw new FleetProtocolError("invalid-payload", "restartRequired must be true for this protocol slice");
	const createdAt = parseCanonicalTime(value.createdAt, "createdAt");
	if (parseCanonicalTime(value.expiresAt, "expiresAt") <= createdAt) throw new FleetProtocolError("invalid-time", "expiresAt must be after createdAt");
}
function canonicalize(value, seen) {
	if (value === null) return "null";
	if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
	if (typeof value === "number") {
		if (!Number.isFinite(value)) throw new FleetProtocolError("invalid-payload", "canonical JSON rejects non-finite numbers");
		return JSON.stringify(value);
	}
	if (Array.isArray(value)) {
		if (seen.has(value)) throw new FleetProtocolError("invalid-payload", "canonical JSON rejects cycles");
		seen.add(value);
		const encoded = "[" + value.map((item) => canonicalize(item, seen)).join(",") + "]";
		seen.delete(value);
		return encoded;
	}
	if (isRecord$2(value)) {
		const prototype = Object.getPrototypeOf(value);
		if (prototype !== Object.prototype && prototype !== null) throw new FleetProtocolError("invalid-payload", "canonical JSON accepts only plain objects");
		if (seen.has(value)) throw new FleetProtocolError("invalid-payload", "canonical JSON rejects cycles");
		seen.add(value);
		const encoded = "{" + Object.keys(value).sort().map((key) => {
			const item = value[key];
			if (item === void 0) throw new FleetProtocolError("invalid-payload", "canonical JSON rejects undefined");
			return JSON.stringify(key) + ":" + canonicalize(item, seen);
		}).join(",") + "}";
		seen.delete(value);
		return encoded;
	}
	throw new FleetProtocolError("invalid-payload", "value is not representable as canonical JSON");
}
function canonicalJson(value) {
	return canonicalize(value, /* @__PURE__ */ new Set());
}
function sha256Canonical(value) {
	return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}
function createFleetPlan(body) {
	validatePlanBody(body);
	const digest = sha256Canonical(body);
	return Object.freeze({
		...body,
		planId: "plan:" + digest,
		digest
	});
}
function validateFleetPlan(value) {
	assertExactKeys$1(value, PLAN_KEYS, "plan");
	const body = {
		protocolVersion: value.protocolVersion,
		deviceId: value.deviceId,
		profile: value.profile,
		manifestDigest: value.manifestDigest,
		profileHash: value.profileHash,
		observedDshVersion: value.observedDshVersion,
		pluginId: value.pluginId,
		action: value.action,
		fromSpec: value.fromSpec,
		exactToSpec: value.exactToSpec,
		sourceKind: value.sourceKind,
		restartRequired: value.restartRequired,
		createdAt: value.createdAt,
		expiresAt: value.expiresAt
	};
	validatePlanBody(body);
	assertDigest$2(value.digest, "digest");
	const digest = sha256Canonical(body);
	if (value.digest !== digest || value.planId !== "plan:" + digest) throw new FleetProtocolError("plan-integrity-failed", "plan id or digest does not match its canonical body");
}
function asTimestamp(value, field) {
	if (value instanceof Date) {
		const timestamp = value.getTime();
		if (!Number.isFinite(timestamp)) throw new FleetProtocolError("invalid-time", field + " is invalid");
		return timestamp;
	}
	return parseCanonicalTime(value, field);
}
function validateFleetPlanApproval(plan, approval, now) {
	validateFleetPlan(plan);
	assertExactKeys$1(approval, APPROVAL_KEYS, "approval");
	if (approval.protocolVersion !== 1) throw new FleetProtocolError("invalid-protocol", "unsupported approval protocol version");
	assertNonEmpty(approval.approvalId, "approvalId");
	assertNonEmpty(approval.principalId, "approval.principalId");
	assertNonEmpty(approval.planId, "approval.planId");
	assertDigest$2(approval.planDigest, "approval.planDigest");
	assertNonEmpty(approval.deviceId, "approval.deviceId");
	assertNonEmpty(approval.profile, "approval.profile");
	const approvedAt = parseCanonicalTime(approval.approvedAt, "approvedAt");
	const expiresAt = parseCanonicalTime(approval.expiresAt, "approval.expiresAt");
	const nowAt = asTimestamp(now, "now");
	const planCreatedAt = Date.parse(plan.createdAt);
	const planExpiresAt = Date.parse(plan.expiresAt);
	if (approval.planId !== plan.planId || approval.planDigest !== plan.digest || approval.deviceId !== plan.deviceId || approval.profile !== plan.profile) throw new FleetProtocolError("approval-mismatch", "approval is not bound to this exact plan, device and profile");
	if (approvedAt < planCreatedAt || expiresAt <= approvedAt || expiresAt > planExpiresAt) throw new FleetProtocolError("approval-mismatch", "approval lifetime is outside the plan lifetime");
	if (nowAt < approvedAt) throw new FleetProtocolError("approval-mismatch", "approval is not active yet");
	if (nowAt >= planExpiresAt) throw new FleetProtocolError("plan-expired", "plan has expired");
	if (nowAt >= expiresAt) throw new FleetProtocolError("approval-expired", "approval has expired");
	return Object.freeze({ idempotencyKey: "approval:" + sha256Canonical(approval) });
}
var FleetPlannerError = class extends Error {
	code;
	constructor(code, message) {
		super(message);
		this.name = "FleetPlannerError";
		this.code = code;
	}
};
const INPUT_KEYS = [
	"manifest",
	"manifestDigest",
	"dependencies",
	"profileHash",
	"observedDshVersion",
	"now",
	"pluginId",
	"deviceId",
	"profile",
	"planTtlMs"
];
const MANIFEST_KEYS = [
	"schemaVersion",
	"team",
	"devices",
	"plugins"
];
const TEAM_KEYS = ["id", "name"];
const DEVICE_KEYS = [
	"assignedTo",
	"class",
	"channel",
	"labels"
];
const PLUGIN_KEYS = [
	"id",
	"spec",
	"source",
	"revision",
	"profiles",
	"runtimeModules",
	"target"
];
const TARGET_KEYS = [
	"devices",
	"classes",
	"channels"
];
function isRecord$1(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function rejectUnknownKeys(value, keys, label) {
	if (!isRecord$1(value)) throw new FleetPlannerError("invalid-input", label + " must be an object");
	const allowed = new Set(keys);
	for (const key of Object.keys(value)) if (!allowed.has(key)) throw new FleetPlannerError("invalid-input", label + " contains unsupported field " + JSON.stringify(key));
}
function trimmed(value, field) {
	if (typeof value !== "string" || value.trim().length === 0) throw new FleetPlannerError("invalid-input", field + " must be a non-empty string");
	return value.trim();
}
function canonicalNow(value) {
	const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
	if (!Number.isFinite(date.getTime())) throw new FleetPlannerError("invalid-input", "now must be a valid timestamp");
	return date.toISOString();
}
function targetsDevice(plugin, deviceId, device) {
	const target = plugin.target;
	if (target === void 0) return true;
	rejectUnknownKeys(target, TARGET_KEYS, "plugin.target");
	if (target.devices !== void 0 && !target.devices.includes(deviceId)) return false;
	if (target.classes !== void 0 && !target.classes.includes(device.class)) return false;
	if (target.channels !== void 0 && !target.channels.includes(device.channel)) return false;
	return true;
}
function desiredExactSource(plugin) {
	rejectUnknownKeys(plugin, PLUGIN_KEYS, "plugin");
	const spec = trimmed(plugin.spec, "plugin.spec");
	if (plugin.source === void 0) {
		const sourceKind = exactSourceKind(spec);
		if (sourceKind === null) throw new FleetPlannerError("unsupported-source", "stable plans require exact npm semver or github:owner/repo#40sha");
		return {
			sourceKind,
			exactToSpec: spec
		};
	}
	const source = trimmed(plugin.source, "plugin.source");
	if (source === "npm") {
		const revision = trimmed(plugin.revision, "plugin.revision");
		if (spec !== revision || exactSourceKind(revision) !== "npm") throw new FleetPlannerError("unsupported-source", "npm plans require one exact semver revision");
		return {
			sourceKind: "npm",
			exactToSpec: revision
		};
	}
	if (/^github:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\/[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(source)) {
		const revision = trimmed(plugin.revision, "plugin.revision");
		if (!/^[0-9a-fA-F]{40}$/.test(revision)) throw new FleetPlannerError("unsupported-source", "GitHub plans require a 40-hex commit revision");
		const exactToSpec = source + "#" + revision.toLowerCase();
		if (spec.toLowerCase() !== exactToSpec.toLowerCase()) throw new FleetPlannerError("unsupported-source", "plugin.spec must match its exact GitHub source and revision");
		return {
			sourceKind: "github",
			exactToSpec
		};
	}
	throw new FleetPlannerError("unsupported-source", "URLs, tags, links, files, workspaces and shell sources are not supported");
}
function selectedPlugin(manifest, pluginId, profile, deviceId, device) {
	const matches = manifest.plugins.filter((plugin) => plugin.id === pluginId && (plugin.profiles === void 0 || plugin.profiles.includes(profile)) && targetsDevice(plugin, deviceId, device));
	if (matches.length === 0) throw new FleetPlannerError("plugin-not-targeted", "plugin is not targeted to this device and profile");
	if (matches.length !== 1) throw new FleetPlannerError("ambiguous-plugin", "more than one plugin variant targets this device and profile");
	return matches[0];
}
function createAgentPlan(input) {
	rejectUnknownKeys(input, INPUT_KEYS, "planner input");
	rejectUnknownKeys(input.manifest, MANIFEST_KEYS, "manifest");
	rejectUnknownKeys(input.manifest.team, TEAM_KEYS, "manifest.team");
	if (input.manifest.schemaVersion !== 1 || !Array.isArray(input.manifest.plugins) || !isRecord$1(input.manifest.devices)) throw new FleetPlannerError("invalid-input", "planner requires a parsed schemaVersion 1 manifest");
	if (!isRecord$1(input.dependencies)) throw new FleetPlannerError("invalid-input", "dependencies must be an object");
	const deviceId = trimmed(input.deviceId, "deviceId");
	const profile = trimmed(input.profile, "profile");
	const pluginId = trimmed(input.pluginId, "pluginId");
	if (!isSafeNpmPackageName(pluginId)) throw new FleetPlannerError("invalid-input", "pluginId must be one literal lowercase npm package name");
	const observedDshVersion = trimmed(input.observedDshVersion, "observedDshVersion");
	if (!isSupportedDshVersion(observedDshVersion)) throw new FleetPlannerError("unsupported-dsh-version", "DSH version is outside the supported agent range");
	const device = input.manifest.devices[deviceId];
	if (device === void 0) throw new FleetPlannerError("unknown-device", "device is not registered in the manifest");
	rejectUnknownKeys(device, DEVICE_KEYS, "device");
	if (device.channel !== "stable") throw new FleetPlannerError("device-not-stable", "this planner slice only supports stable devices");
	const { sourceKind, exactToSpec } = desiredExactSource(selectedPlugin(input.manifest, pluginId, profile, deviceId, device));
	const actualSpec = input.dependencies[pluginId];
	if (actualSpec === exactToSpec) throw new FleetPlannerError("already-aligned", "plugin is already aligned; no plan is created");
	if (actualSpec !== void 0 && (typeof actualSpec !== "string" || actualSpec.trim().length === 0)) throw new FleetPlannerError("invalid-input", "installed dependency spec must be a non-empty string");
	const createdAt = canonicalNow(input.now);
	const planTtlMs = input.planTtlMs ?? 3e5;
	if (!Number.isSafeInteger(planTtlMs) || planTtlMs < 6e4 || planTtlMs > 36e5) throw new FleetPlannerError("invalid-input", "planTtlMs must be an integer from 60000 to 3600000");
	const expiresAt = new Date(Date.parse(createdAt) + planTtlMs).toISOString();
	try {
		return createFleetPlan({
			protocolVersion: 1,
			deviceId,
			profile,
			manifestDigest: trimmed(input.manifestDigest, "manifestDigest").toLowerCase(),
			profileHash: trimmed(input.profileHash, "profileHash").toLowerCase(),
			observedDshVersion,
			pluginId,
			action: actualSpec === void 0 ? "install" : "update",
			fromSpec: actualSpec ?? null,
			exactToSpec,
			sourceKind,
			restartRequired: true,
			createdAt,
			expiresAt
		});
	} catch (error) {
		if (error instanceof FleetProtocolError) throw error;
		throw new FleetPlannerError("invalid-input", error instanceof Error ? error.message : String(error));
	}
}
//#endregion
//#region src/agent/runtime.ts
const SNAPSHOT_FILES = [
	"package.json",
	"pnpm-lock.yaml",
	"pnpm-workspace.yaml",
	"cordis.patch.yml"
];
const MAX_OUTPUT_BYTES = 1048576;
var AgentRuntimeError = class extends Error {
	code;
	constructor(code, message) {
		super(message);
		this.name = "AgentRuntimeError";
		this.code = code;
	}
};
function profileDir(config) {
	return join(config.dshHome, "profiles", config.profile);
}
function controlledEnv(config) {
	const path = [.../* @__PURE__ */ new Set([
		dirname(config.pnpmBinary),
		dirname(config.dshBinary),
		dirname(process.execPath),
		"/opt/homebrew/bin",
		"/usr/bin",
		"/bin"
	])].join(":");
	const env = {};
	for (const key of [
		"HOME",
		"USER",
		"LOGNAME",
		"TMPDIR",
		"LANG",
		"LC_ALL",
		"SHELL",
		"TERM",
		"XDG_CONFIG_HOME",
		"XDG_CACHE_HOME"
	]) if (process.env[key] !== void 0) env[key] = process.env[key];
	return {
		...env,
		DSH_HOME: config.dshHome,
		PATH: path,
		GIT_TERMINAL_PROMPT: "0"
	};
}
function runFile(file, args, options = {}) {
	return new Promise((resolve, reject) => {
		const grouped = process.platform !== "win32";
		const child = spawn(file, args, {
			stdio: options.ignoreOutput === true ? "ignore" : [
				"ignore",
				"pipe",
				"pipe"
			],
			shell: false,
			detached: grouped,
			...options.env === void 0 ? {} : { env: options.env },
			...options.cwd === void 0 ? {} : { cwd: options.cwd }
		});
		let stdout = "";
		let stderr = "";
		let settled = false;
		let timedOut = false;
		let forceTimer;
		const killTree = (signal) => {
			try {
				if (grouped && child.pid !== void 0) process.kill(-child.pid, signal);
				else child.kill(signal);
			} catch (error) {
				if (error.code !== "ESRCH") throw error;
			}
		};
		const finish = (action) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			if (forceTimer !== void 0) clearTimeout(forceTimer);
			action();
		};
		const timer = setTimeout(() => {
			timedOut = true;
			killTree("SIGTERM");
			forceTimer = setTimeout(() => killTree("SIGKILL"), 2e3);
			forceTimer.unref();
		}, options.timeoutMs ?? 12e4);
		timer.unref();
		child.stdout?.setEncoding("utf8");
		child.stderr?.setEncoding("utf8");
		child.stdout?.on("data", (chunk) => {
			stdout += chunk;
			if (Buffer.byteLength(stdout) > MAX_OUTPUT_BYTES) child.kill("SIGTERM");
		});
		child.stderr?.on("data", (chunk) => {
			stderr += chunk;
			if (Buffer.byteLength(stderr) > MAX_OUTPUT_BYTES) child.kill("SIGTERM");
		});
		child.once("error", () => finish(() => {
			reject(new AgentRuntimeError("command-unavailable", "required executable is unavailable"));
		}));
		child.once("close", (code) => finish(() => {
			const exitCode = code ?? 1;
			if (timedOut) reject(new AgentRuntimeError("command-timeout", "controlled command exceeded its timeout"));
			else if (exitCode !== 0 && options.allowFailure !== true) reject(new AgentRuntimeError("command-failed", "controlled command failed"));
			else resolve({
				stdout,
				stderr,
				code: exitCode
			});
		}));
	});
}
function sha256$2(value) {
	return createHash("sha256").update(value, "utf8").digest("hex");
}
async function readOptional(path) {
	try {
		return await readFile(path, "utf8");
	} catch (error) {
		if (error.code === "ENOENT") return null;
		throw error;
	}
}
async function readRegularOptional(path) {
	try {
		const info = await lstat(path);
		if (info.isSymbolicLink() || !info.isFile()) throw new AgentRuntimeError("unsafe-profile-file", "profile state accepts regular files only");
		return await readFile(path, "utf8");
	} catch (error) {
		if (error.code === "ENOENT") return null;
		throw error;
	}
}
async function computeProfileHash(config) {
	const dir = profileDir(config);
	const files = {};
	for (const name of SNAPSHOT_FILES) files[name] = await readRegularOptional(join(dir, name));
	return sha256$2(JSON.stringify(files));
}
async function readDshVersion(config) {
	const version = (await runFile(config.dshBinary, ["--version"], {
		env: controlledEnv(config),
		timeoutMs: 1e4
	})).stdout.trim();
	if (version.length === 0) throw new AgentRuntimeError("dsh-version-unavailable", "DSH version is unavailable");
	return version;
}
async function loadState(config) {
	const manifestSource = await readFile(config.manifestPath, "utf8");
	const manifest = parseFleetManifest(manifestSource);
	const profileSource = await readRegularOptional(join(profileDir(config), "package.json"));
	const parsed = profileSource === null ? {} : JSON.parse(profileSource);
	return {
		manifest,
		manifestDigest: sha256$2(manifestSource),
		dependencies: parsed.dependencies ?? {},
		profileHash: await computeProfileHash(config),
		dshVersion: await readDshVersion(config)
	};
}
function planPath(config, planId) {
	if (!/^plan:[0-9a-f]{64}$/.test(planId)) throw new AgentRuntimeError("invalid-plan-id", "plan id is invalid");
	return join(config.stateDir, "plans", planId.slice(5) + ".json");
}
function actionPath(config, planId) {
	if (!/^plan:[0-9a-f]{64}$/.test(planId)) throw new AgentRuntimeError("invalid-plan-id", "plan id is invalid");
	return join(config.stateDir, "actions", planId.slice(5) + ".json");
}
async function atomicJson(path, value) {
	await mkdir(dirname(path), {
		recursive: true,
		mode: 448
	});
	const temporary = path + "." + randomUUID() + ".tmp";
	await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 384 });
	await rename(temporary, path);
}
async function readJson(path) {
	const source = await readOptional(path);
	return source === null ? null : JSON.parse(source);
}
async function audit(config, event) {
	await mkdir(config.stateDir, {
		recursive: true,
		mode: 448
	});
	await appendFile(join(config.stateDir, "audit.jsonl"), JSON.stringify({
		eventId: randomUUID(),
		at: (/* @__PURE__ */ new Date()).toISOString(),
		deviceId: config.deviceId,
		...event
	}) + "\n", { mode: 384 });
}
async function processIsAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error.code !== "ESRCH";
	}
}
async function withProfileLock(config, operation) {
	const lockDir = join(config.stateDir, "locks");
	await mkdir(lockDir, {
		recursive: true,
		mode: 448
	});
	const identity = sha256$2(config.dshHome + "\0" + config.profile);
	const lockPath = join(lockDir, identity + ".lock");
	const token = randomUUID();
	for (;;) try {
		const handle = await open(lockPath, "wx", 384);
		try {
			await handle.writeFile(JSON.stringify({
				token,
				pid: process.pid,
				createdAt: (/* @__PURE__ */ new Date()).toISOString()
			}) + "\n");
		} finally {
			await handle.close();
		}
		break;
	} catch (error) {
		if (error.code !== "EEXIST") throw error;
		let owner = null;
		let ageMs = 0;
		try {
			const info = await lstat(lockPath);
			if (info.isSymbolicLink() || !info.isFile()) throw new AgentRuntimeError("unsafe-state-file", "fleet lock must be a regular file");
			ageMs = Date.now() - info.mtimeMs;
			owner = JSON.parse(await readFile(lockPath, "utf8"));
		} catch (readError) {
			if (readError.code === "ENOENT") continue;
			if (readError instanceof AgentRuntimeError) throw readError;
		}
		const ownerPid = typeof owner?.pid === "number" && Number.isSafeInteger(owner.pid) && owner.pid > 0 ? owner.pid : null;
		if (ownerPid !== null && await processIsAlive(ownerPid) || ownerPid === null && ageMs < 1e4) throw new AgentRuntimeError("agent-busy", "another fleet action is already running for this profile");
		await rm(lockPath, { force: true });
	}
	try {
		return await operation();
	} finally {
		try {
			if (JSON.parse(await readFile(lockPath, "utf8")).token === token) await rm(lockPath, { force: true });
		} catch (error) {
			if (error.code !== "ENOENT") throw error;
		}
	}
}
async function saveAction(config, record, state, fields = {}) {
	const next = {
		...record,
		...fields,
		state,
		updatedAt: (/* @__PURE__ */ new Date()).toISOString()
	};
	await atomicJson(actionPath(config, record.planId), next);
	return next;
}
async function snapshotProfile(config, plan) {
	const destination = join(config.stateDir, "snapshots", plan.digest);
	await rm(destination, {
		recursive: true,
		force: true
	});
	await mkdir(destination, {
		recursive: true,
		mode: 448
	});
	let profileDirectoryPresent = true;
	try {
		const info = await lstat(profileDir(config));
		if (info.isSymbolicLink() || !info.isDirectory()) throw new AgentRuntimeError("unsafe-profile-directory", "profile state accepts a regular directory only");
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
		profileDirectoryPresent = false;
	}
	const present = {};
	for (const name of SNAPSHOT_FILES) {
		const source = join(profileDir(config), name);
		try {
			const info = await lstat(source);
			if (info.isSymbolicLink() || !info.isFile()) throw new AgentRuntimeError("unsafe-profile-file", "profile snapshots accept regular files only");
			await copyFile(source, join(destination, name));
			present[name] = true;
		} catch (error) {
			if (error.code !== "ENOENT") throw error;
			present[name] = false;
		}
	}
	if (profileDirectoryPresent && (present["package.json"] !== true || present["pnpm-lock.yaml"] !== true)) throw new AgentRuntimeError("profile-not-snapshotable", "an existing profile requires package.json and pnpm-lock.yaml for rollback");
	await atomicJson(join(destination, "snapshot.json"), {
		planId: plan.planId,
		digest: plan.digest,
		manifestDigest: plan.manifestDigest,
		profileHash: plan.profileHash,
		profileDirectoryPresent,
		present
	});
}
async function restoreProfile(config, plan) {
	const source = join(config.stateDir, "snapshots", plan.digest);
	const metadataSource = await readRegularOptional(join(source, "snapshot.json"));
	if (metadataSource === null) throw new AgentRuntimeError("snapshot-missing", "profile snapshot is unavailable");
	const metadata = JSON.parse(metadataSource);
	if (metadata.planId !== plan.planId || metadata.digest !== plan.digest || metadata.manifestDigest !== plan.manifestDigest || metadata.profileHash !== plan.profileHash) throw new AgentRuntimeError("snapshot-mismatch", "profile snapshot does not match the approved plan");
	const targetDir = profileDir(config);
	try {
		const info = await lstat(targetDir);
		if (info.isSymbolicLink() || !info.isDirectory()) throw new AgentRuntimeError("unsafe-profile-directory", "profile state accepts a regular directory only");
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
	if (metadata.profileDirectoryPresent !== true) {
		await rm(targetDir, {
			recursive: true,
			force: true
		});
		return;
	}
	if (metadata.present["package.json"] !== true || metadata.present["pnpm-lock.yaml"] !== true) throw new AgentRuntimeError("snapshot-mismatch", "profile snapshot cannot rebuild the dependency tree");
	await mkdir(targetDir, {
		recursive: true,
		mode: 448
	});
	for (const name of SNAPSHOT_FILES) {
		const destination = join(targetDir, name);
		await rm(destination, { force: true });
		if (metadata.present[name] === true) await copyFile(join(source, name), destination);
	}
	await runFile(config.pnpmBinary, [
		"install",
		"--frozen-lockfile",
		"--ignore-scripts"
	], {
		cwd: targetDir,
		env: controlledEnv(config),
		timeoutMs: 12e4
	});
	if (await computeProfileHash(config) !== plan.profileHash) throw new AgentRuntimeError("rollback-profile-mismatch", "restored profile does not match the approved snapshot");
}
async function restartDsh(config) {
	if (config.restart.kind === "none") return;
	const env = controlledEnv(config);
	await runFile(config.restart.screenBinary, [
		"-S",
		config.restart.sessionName,
		"-X",
		"quit"
	], {
		env,
		timeoutMs: 1e4,
		allowFailure: true
	});
	const listeners = await runFile(config.restart.lsofBinary, [
		"-nP",
		"-t",
		"-iTCP:" + String(config.restart.port),
		"-sTCP:LISTEN"
	], {
		env,
		timeoutMs: 1e4,
		allowFailure: true
	});
	const pids = listeners.stdout.trim() === "" ? [] : listeners.stdout.trim().split(/\s+/).map((value) => Number(value));
	if (pids.some((pid) => !Number.isSafeInteger(pid) || pid <= 0) || pids.length > 1) throw new AgentRuntimeError("restart-owner-ambiguous", "DSH restart found an ambiguous listener owner");
	const listenerPid = pids[0];
	if (listenerPid !== void 0) {
		const command = (await runFile(config.restart.psBinary, [
			"-p",
			String(listenerPid),
			"-o",
			"command="
		], {
			env,
			timeoutMs: 1e4
		})).stdout.trim();
		const hasWebToken = /(?:^|\s)web(?:\s|$)/.test(command);
		const hasPort = command.includes("--port " + String(config.restart.port));
		if (!config.restart.ownerMarkers.some((marker) => command.includes(marker)) || !hasWebToken || !hasPort) throw new AgentRuntimeError("restart-owner-mismatch", "configured port is not owned by a recognizable DSH Web process");
		try {
			process.kill(listenerPid, "SIGTERM");
		} catch (error) {
			if (error.code !== "ESRCH") throw error;
		}
		const deadline = Date.now() + 5e3;
		while (Date.now() < deadline && await processIsAlive(listenerPid)) await new Promise((resolve) => setTimeout(resolve, 100));
		if (await processIsAlive(listenerPid)) try {
			process.kill(listenerPid, "SIGKILL");
		} catch (error) {
			if (error.code !== "ESRCH") throw error;
		}
	}
	if ((await runFile(config.restart.screenBinary, [
		"-dmS",
		config.restart.sessionName,
		"/usr/bin/env",
		"DSH_HOME=" + config.dshHome,
		"PATH=" + env.PATH,
		config.dshBinary,
		"web",
		"--host",
		config.restart.host,
		"--port",
		String(config.restart.port)
	], {
		env,
		timeoutMs: 1e4,
		allowFailure: true,
		ignoreOutput: true
	})).code !== 0) throw new AgentRuntimeError("restart-failed", "DSH restart failed");
}
async function waitForHttp(url, timeoutMs) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		try {
			const response = await fetch(url, { signal: AbortSignal.timeout(Math.min(3e3, Math.max(1, deadline - Date.now()))) });
			if (response.ok) return response;
			response.status;
		} catch (error) {}
		await new Promise((resolve) => setTimeout(resolve, 350));
	}
	throw new AgentRuntimeError("health-timeout", "DSH health endpoint did not recover before timeout");
}
async function verifyHealth(config, plan) {
	await runFile(config.dshBinary, [
		"--profile",
		config.profile,
		"--dump-config"
	], {
		env: controlledEnv(config),
		timeoutMs: 2e4
	});
	if (plan !== void 0) {
		const source = await readRegularOptional(join(profileDir(config), "package.json"));
		if (source === null) throw new AgentRuntimeError("profile-missing", "DSH profile is missing after apply");
		if (JSON.parse(source).dependencies?.[plan.pluginId] !== plan.exactToSpec) throw new AgentRuntimeError("profile-mismatch", "installed dependency does not match the approved plan");
	}
	if (config.health.url === void 0) return;
	await waitForHttp(config.health.url, config.health.timeoutMs);
	if (!config.health.requireFleetRpc) return;
	const endpoint = new URL("/dsh-fleet/status", config.health.url);
	const deadline = Date.now() + config.health.timeoutMs;
	let targetPending = plan !== void 0;
	while (Date.now() < deadline) {
		const rpcId = "fleet-agent-health-" + randomUUID();
		try {
			const response = await fetch(endpoint, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					type: "client-request",
					rpcId,
					method: "status",
					payload: null
				}),
				signal: AbortSignal.timeout(Math.min(3e3, Math.max(1, deadline - Date.now())))
			});
			if (response.ok) {
				const body = await response.json();
				const fleetHealthy = body.rpcId === rpcId && body.result?.ok === true && body.result.value?.summary?.failed === 0;
				const target = plan === void 0 ? void 0 : body.result?.value?.plugins?.find((item) => item.id === plan.pluginId);
				targetPending = plan !== void 0 && target?.state !== "aligned";
				if (fleetHealthy && !targetPending) return;
			}
		} catch {}
		await new Promise((resolve) => setTimeout(resolve, 350));
	}
	if (targetPending) throw new AgentRuntimeError("plugin-not-active", "approved plugin did not become active");
	throw new AgentRuntimeError("fleet-rpc-unhealthy", "Fleet RPC reported an unhealthy runtime");
}
function installArgument(plan) {
	return plan.pluginId + "@" + plan.exactToSpec;
}
async function applyPackage(config, plan) {
	await runFile(config.pnpmBinary, ["--version"], {
		env: controlledEnv(config),
		timeoutMs: 1e4
	});
	await runFile(config.dshBinary, [
		"plugin",
		"--profile",
		config.profile,
		"add",
		installArgument(plan),
		"--save-exact",
		"--ignore-scripts"
	], {
		env: controlledEnv(config),
		timeoutMs: 12e4
	});
}
async function inspectAgent(config, now = /* @__PURE__ */ new Date()) {
	const state = await loadState(config);
	const ids = [...new Set(state.manifest.plugins.map((plugin) => plugin.id))].sort();
	const candidates = [];
	for (const pluginId of ids) try {
		const plan = createAgentPlan({
			manifest: state.manifest,
			manifestDigest: state.manifestDigest,
			dependencies: state.dependencies,
			profileHash: state.profileHash,
			observedDshVersion: state.dshVersion,
			now,
			pluginId,
			deviceId: config.deviceId,
			profile: config.profile,
			planTtlMs: config.planTtlMs
		});
		candidates.push({
			pluginId: plan.pluginId,
			action: plan.action,
			fromSpec: plan.fromSpec,
			exactToSpec: plan.exactToSpec,
			sourceKind: plan.sourceKind
		});
	} catch (error) {
		const code = error.code;
		if (code !== "already-aligned" && code !== "plugin-not-targeted") throw error;
	}
	return {
		protocolVersion: 1,
		deviceId: config.deviceId,
		profile: config.profile,
		dshVersion: state.dshVersion,
		manifestDigest: state.manifestDigest,
		profileHash: state.profileHash,
		candidates
	};
}
async function createStoredPlan(config, pluginId, now = /* @__PURE__ */ new Date()) {
	const state = await loadState(config);
	const plan = createAgentPlan({
		manifest: state.manifest,
		manifestDigest: state.manifestDigest,
		dependencies: state.dependencies,
		profileHash: state.profileHash,
		observedDshVersion: state.dshVersion,
		now,
		pluginId,
		deviceId: config.deviceId,
		profile: config.profile,
		planTtlMs: config.planTtlMs
	});
	await atomicJson(planPath(config, plan.planId), plan);
	await audit(config, {
		type: "plan/created",
		planId: plan.planId,
		pluginId: plan.pluginId,
		action: plan.action
	});
	return plan;
}
async function readAction(config, planId) {
	return readJson(actionPath(config, planId));
}
async function recoverInterrupted(config, plan, record) {
	let current = await saveAction(config, record, "rollback", { errorCode: "interrupted-action" });
	try {
		await restoreProfile(config, plan);
		current = await saveAction(config, current, "rollback-restarting");
		await restartDsh(config);
		current = await saveAction(config, current, "rollback-verifying");
		await verifyHealth(config);
		current = await saveAction(config, current, "rolled-back", { result: "rolled-back" });
		await audit(config, {
			type: "capability/rolled-back",
			planId: plan.planId,
			result: "interrupted-action"
		});
		return current;
	} catch {
		current = await saveAction(config, current, "manual-intervention", {
			result: "manual-intervention",
			errorCode: "rollback-failed"
		});
		await audit(config, {
			type: "capability/failed",
			planId: plan.planId,
			result: "manual-intervention"
		});
		return current;
	}
}
async function applyStoredPlanLocked(config, approval, now) {
	const plan = await readJson(planPath(config, approval.planId));
	if (plan === null) throw new AgentRuntimeError("plan-not-found", "approved plan was not found");
	validateFleetPlan(plan);
	const existing = await readAction(config, plan.planId);
	let validation;
	try {
		validation = validateFleetPlanApproval(plan, approval, now);
	} catch (error) {
		if (existing !== null && existing.state !== "succeeded" && existing.state !== "rolled-back" && existing.state !== "manual-intervention") return recoverInterrupted(config, plan, existing);
		throw error;
	}
	if (existing !== null) {
		if (existing.idempotencyKey !== validation.idempotencyKey) {
			if (existing.state !== "succeeded" && existing.state !== "rolled-back" && existing.state !== "manual-intervention") return recoverInterrupted(config, plan, existing);
			throw new AgentRuntimeError("idempotency-conflict", "plan already has a different approval");
		}
		if (existing.state === "succeeded" || existing.state === "rolled-back" || existing.state === "manual-intervention") return existing;
		return recoverInterrupted(config, plan, existing);
	}
	const currentState = await loadState(config);
	if (currentState.manifestDigest !== plan.manifestDigest || currentState.profileHash !== plan.profileHash || currentState.dshVersion !== plan.observedDshVersion) throw new FleetProtocolError("approval-mismatch", "manifest, profile or DSH version changed after the plan was created");
	const recordSeed = {
		planId: plan.planId,
		planDigest: plan.digest,
		approvalId: approval.approvalId,
		principalId: approval.principalId,
		idempotencyKey: validation.idempotencyKey,
		deviceId: plan.deviceId,
		profile: plan.profile,
		pluginId: plan.pluginId,
		action: plan.action,
		state: "staged",
		updatedAt: (/* @__PURE__ */ new Date()).toISOString()
	};
	await audit(config, {
		type: "plan/approved",
		planId: plan.planId,
		approvalId: approval.approvalId,
		principalId: approval.principalId
	});
	await snapshotProfile(config, plan);
	let record = await saveAction(config, recordSeed, "staged");
	try {
		record = await saveAction(config, record, "applying");
		await applyPackage(config, plan);
		record = await saveAction(config, record, "restarting");
		await restartDsh(config);
		record = await saveAction(config, record, "verifying");
		await verifyHealth(config, plan);
		record = await saveAction(config, record, "succeeded", { result: "success" });
		await audit(config, {
			type: "capability/applied",
			planId: plan.planId,
			pluginId: plan.pluginId,
			result: "success"
		});
		return record;
	} catch (error) {
		const errorCode = typeof error.code === "string" ? error.code : "apply-failed";
		record = await saveAction(config, record, "rollback", { errorCode });
		await audit(config, {
			type: "capability/failed",
			planId: plan.planId,
			pluginId: plan.pluginId,
			result: errorCode
		});
		try {
			await restoreProfile(config, plan);
			record = await saveAction(config, record, "rollback-restarting");
			await restartDsh(config);
			record = await saveAction(config, record, "rollback-verifying");
			await verifyHealth(config);
			record = await saveAction(config, record, "rolled-back", { result: "rolled-back" });
			await audit(config, {
				type: "capability/rolled-back",
				planId: plan.planId,
				result: errorCode
			});
			return record;
		} catch {
			record = await saveAction(config, record, "manual-intervention", {
				result: "manual-intervention",
				errorCode: "rollback-failed"
			});
			await audit(config, {
				type: "capability/failed",
				planId: plan.planId,
				result: "manual-intervention"
			});
			return record;
		}
	}
}
async function applyStoredPlan(config, approval, now = /* @__PURE__ */ new Date()) {
	return withProfileLock(config, () => applyStoredPlanLocked(config, approval, now));
}
//#endregion
//#region src/host/agent-client.ts
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
var AgentClientError = class extends Error {
	code;
	constructor(code, message) {
		super(message);
		this.name = "AgentClientError";
		this.code = code;
	}
};
function safePath(value, field) {
	if (!isAbsolute(value) || normalize(value) !== value || !/^\/[A-Za-z0-9._/-]+$/.test(value)) throw new TypeError(field + " must be a normalized absolute path without shell metacharacters");
	return value;
}
function nonEmpty(value, field) {
	if (value.trim().length === 0) throw new TypeError(field + " must not be empty");
	return value.trim();
}
function validateAgentTarget(target) {
	const deviceId = nonEmpty(target.deviceId, "target.deviceId");
	if (!/^[A-Za-z0-9._-]+$/.test(deviceId)) throw new TypeError("target.deviceId contains unsupported characters");
	if (target.transport !== "local" && target.transport !== "ssh") throw new TypeError("target.transport must be local or ssh");
	const sshHost = target.sshHost?.trim();
	if (target.transport === "ssh" && (sshHost === void 0 || sshHost.startsWith("-") || !/^[A-Za-z0-9._-]+$/.test(sshHost))) throw new TypeError("target.sshHost must be a configured host alias");
	if (target.transport === "local" && sshHost !== void 0) throw new TypeError("local target must not define sshHost");
	return {
		deviceId,
		transport: target.transport,
		...sshHost === void 0 ? {} : { sshHost },
		nodeBinary: safePath(target.nodeBinary, "target.nodeBinary"),
		agentPath: safePath(target.agentPath, "target.agentPath"),
		configPath: safePath(target.configPath, "target.configPath")
	};
}
function childInvocation(target, command) {
	const agentArgs = [
		target.nodeBinary,
		target.agentPath,
		"--config",
		target.configPath,
		command
	];
	if (target.transport === "local") return {
		file: target.nodeBinary,
		args: agentArgs.slice(1)
	};
	return {
		file: "/usr/bin/ssh",
		args: [
			"-o",
			"BatchMode=yes",
			"-o",
			"ConnectTimeout=8",
			"-o",
			"ServerAliveInterval=5",
			"-o",
			"ServerAliveCountMax=2",
			"--",
			target.sshHost,
			...agentArgs
		]
	};
}
function safeAgentError(value) {
	const messages = {
		"unsupported-dsh-version": "target DSH must be upgraded to rc.7 before convergence",
		"already-aligned": "plugin is already aligned",
		"plugin-not-targeted": "plugin is not targeted to this device",
		"plan-not-found": "approved plan was not found",
		"approval-mismatch": "approval no longer matches current target state",
		"plan-expired": "plan has expired",
		"approval-expired": "approval has expired"
	};
	const candidate = isRecord(value) ? value.code : void 0;
	const code = typeof candidate === "string" && Object.hasOwn(messages, candidate) ? candidate : "agent-rejected";
	return new AgentClientError(code, messages[code] ?? "fleet agent rejected the request");
}
function callAgent(targetInput, command, payload, timeoutMs, signal) {
	const invocation = childInvocation(validateAgentTarget(targetInput), command);
	return new Promise((resolve, reject) => {
		if (signal?.aborted === true) {
			reject(new AgentClientError("cancelled", "fleet agent request was cancelled"));
			return;
		}
		const child = spawn(invocation.file, invocation.args, {
			stdio: [
				"pipe",
				"pipe",
				"pipe"
			],
			shell: false,
			env: {
				...process.env,
				GIT_TERMINAL_PROMPT: "0"
			}
		});
		let stdout = "";
		let stderrBytes = 0;
		let settled = false;
		const finish = (action) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			signal?.removeEventListener("abort", abort);
			action();
		};
		const abort = () => {
			child.kill("SIGTERM");
			finish(() => reject(new AgentClientError("cancelled", "fleet agent request was cancelled")));
		};
		const timer = setTimeout(() => {
			child.kill("SIGTERM");
			finish(() => reject(new AgentClientError("agent-timeout", "fleet agent did not answer before the timeout")));
		}, timeoutMs);
		timer.unref();
		signal?.addEventListener("abort", abort, { once: true });
		child.once("error", () => finish(() => reject(new AgentClientError("agent-unavailable", "fleet agent transport is unavailable"))));
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk) => {
			if (stdout.length <= 1048576) stdout += chunk;
			if (stdout.length > 1048576) child.kill("SIGTERM");
		});
		child.stderr.on("data", (chunk) => {
			stderrBytes += chunk.length;
			if (stderrBytes > 1048576) child.kill("SIGTERM");
		});
		child.once("close", (code) => {
			finish(() => {
				if (code !== 0) {
					reject(new AgentClientError("agent-failed", "fleet agent command failed"));
					return;
				}
				let response;
				try {
					response = JSON.parse(stdout);
				} catch {
					reject(new AgentClientError("agent-protocol", "fleet agent returned an invalid response"));
					return;
				}
				if (!isRecord(response) || typeof response.ok !== "boolean") {
					reject(new AgentClientError("agent-protocol", "fleet agent returned an invalid response"));
					return;
				}
				if (response.ok !== true) {
					reject(safeAgentError(response.error));
					return;
				}
				if (!Object.hasOwn(response, "value")) {
					reject(new AgentClientError("agent-protocol", "fleet agent returned an invalid response"));
					return;
				}
				resolve(response.value);
			});
		});
		child.stdin.end(JSON.stringify(payload) + "\n");
	});
}
function createAgentClient(config) {
	const targets = config.targets.map(validateAgentTarget);
	const ids = /* @__PURE__ */ new Set();
	for (const target of targets) {
		if (ids.has(target.deviceId)) throw new TypeError("fleet target deviceId values must be unique");
		ids.add(target.deviceId);
	}
	const byId = new Map(targets.map((target) => [target.deviceId, target]));
	return {
		enabled: config.enabled,
		targets: targets.map((target) => ({
			deviceId: target.deviceId,
			transport: target.transport
		})),
		async call(deviceId, command, payload, signal) {
			if (!config.enabled) throw new AgentClientError("agent-disabled", "fleet convergence is disabled");
			const target = byId.get(deviceId);
			if (target === void 0) throw new AgentClientError("target-not-found", "fleet target is not configured");
			return callAgent(target, command, payload, config.timeoutMs, signal);
		}
	};
}
//#endregion
//#region src/platform/delivery.ts
const sha256$1 = (value) => createHash("sha256").update(value).digest("hex");
function canonical(value) {
	if (Array.isArray(value)) return value.map(canonical);
	if (typeof value !== "object" || value === null) return value;
	return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => [key, canonical(item)]));
}
function canonicalSha256(value) {
	return sha256$1(JSON.stringify(canonical(value)));
}
function sealReleaseManifest(release) {
	const { manifestSha256: _ignored, ...body } = release;
	return {
		...body,
		manifestSha256: canonicalSha256(body)
	};
}
function verifyReleaseManifest(release) {
	const { manifestSha256, ...body } = release;
	return /^[a-f0-9]{64}$/.test(manifestSha256) && canonicalSha256(body) === manifestSha256;
}
//#endregion
//#region src/platform/release-deployment.ts
const AGENT_RELEASE_SCHEMA_VERSION = "agent-release/v1";
const AGENT_DEPLOYMENT_SCHEMA_VERSION = "agent-deployment/v1";
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
function clone$1(value) {
	return JSON.parse(JSON.stringify(value));
}
function deepFreeze(value) {
	if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
	Object.freeze(value);
	for (const item of Object.values(value)) deepFreeze(item);
	return value;
}
function sealRelease(body) {
	return deepFreeze({
		...clone$1(body),
		releaseDigest: canonicalSha256(body)
	});
}
function sealDeployment(body) {
	return deepFreeze({
		...clone$1(body),
		deploymentDigest: canonicalSha256(body)
	});
}
function verifyImmutableAgentRelease(release) {
	const { releaseDigest, ...body } = release;
	return /^[a-f0-9]{64}$/.test(releaseDigest) && canonicalSha256(body) === releaseDigest;
}
function verifyAgentDeployment(deployment) {
	const { deploymentDigest, ...body } = deployment;
	return /^[a-f0-9]{64}$/.test(deploymentDigest) && /^[a-f0-9]{64}$/.test(deployment.releaseDigest) && Number.isInteger(deployment.revision) && deployment.revision >= 1 && canonicalSha256(body) === deploymentDigest;
}
function legacyDeploymentId(releaseId) {
	return `legacy-${sha256(`agent-deployment:${releaseId}`).slice(0, 24)}`;
}
/**
* Splits the mutable V1 manifest without changing or rewriting it. The release
* digest excludes every environment-dependent field, so deployment revisions
* cannot change the immutable release identity.
*/
function splitLegacyReleaseManifest(manifest) {
	if (!verifyReleaseManifest(manifest)) throw new TypeError("legacy release manifest verification failed");
	const release = sealRelease({
		schemaVersion: AGENT_RELEASE_SCHEMA_VERSION,
		releaseId: manifest.id,
		agentId: manifest.agentId,
		version: manifest.version,
		policyVersion: manifest.policyVersion,
		createdAt: manifest.createdAt,
		sourceRevision: manifest.sourceRevision,
		identity: clone$1(manifest.identity),
		artifacts: clone$1(manifest.artifacts)
	});
	return {
		release,
		deployment: sealDeployment({
			schemaVersion: AGENT_DEPLOYMENT_SCHEMA_VERSION,
			deploymentId: legacyDeploymentId(manifest.id),
			releaseId: release.releaseId,
			releaseDigest: release.releaseDigest,
			agentId: release.agentId,
			policyVersion: manifest.policyVersion,
			environment: manifest.environment,
			status: manifest.status,
			active: manifest.active,
			revision: Math.max(1, manifest.transitions.length),
			createdAt: manifest.createdAt,
			updatedAt: manifest.updatedAt,
			verifications: clone$1(manifest.verifications),
			...manifest.benchmarkRunId === void 0 ? {} : { benchmarkRunId: manifest.benchmarkRunId },
			...manifest.probeTaskId === void 0 ? {} : { probeTaskId: manifest.probeTaskId },
			gates: clone$1(manifest.gates),
			transitions: clone$1(manifest.transitions),
			...manifest.frozenReason === void 0 ? {} : { frozenReason: manifest.frozenReason },
			legacySourceManifestSha256: manifest.manifestSha256
		})
	};
}
/** Reconstructs the existing V1 object for current Controller/API consumers. */
function projectLegacyReleaseManifest(release, deployment) {
	if (!verifyImmutableAgentRelease(release)) throw new TypeError("immutable release verification failed");
	if (!verifyAgentDeployment(deployment)) throw new TypeError("deployment verification failed");
	if (deployment.releaseId !== release.releaseId || deployment.releaseDigest !== release.releaseDigest || deployment.agentId !== release.agentId) throw new TypeError("deployment does not reference this immutable release");
	return sealReleaseManifest({
		schemaVersion: 1,
		id: release.releaseId,
		agentId: release.agentId,
		version: release.version,
		policyVersion: release.policyVersion,
		status: deployment.status,
		environment: deployment.environment,
		active: deployment.active,
		createdAt: release.createdAt,
		updatedAt: deployment.updatedAt,
		sourceRevision: release.sourceRevision,
		identity: clone$1(release.identity),
		artifacts: clone$1(release.artifacts),
		verifications: clone$1(deployment.verifications),
		...deployment.benchmarkRunId === void 0 ? {} : { benchmarkRunId: deployment.benchmarkRunId },
		...deployment.probeTaskId === void 0 ? {} : { probeTaskId: deployment.probeTaskId },
		gates: clone$1(deployment.gates),
		transitions: clone$1(deployment.transitions),
		...deployment.frozenReason === void 0 ? {} : { frozenReason: deployment.frozenReason }
	});
}
function statusFor(environment) {
	if (environment === "dev") return "draft";
	if (environment === "eval") return "trial";
	if (environment === "shadow") return "canary";
	return "production";
}
const ENVIRONMENTS = [
	"dev",
	"eval",
	"shadow",
	"production"
];
function requiredGateFailures(deployment, target) {
	const targetIndex = ENVIRONMENTS.indexOf(target);
	return deployment.gates.filter((item) => ENVIRONMENTS.indexOf(item.requiredFrom) <= targetIndex && item.status !== "passed");
}
/**
* Advances only Deployment state. Production stays fail-closed behind the same
* probe, independent human review, and longitudinal scorecard gate identifiers.
*/
function promoteAgentDeployment(deployment, target, actor, at = (/* @__PURE__ */ new Date()).toISOString()) {
	if (!verifyAgentDeployment(deployment)) throw new TypeError("deployment verification failed");
	const currentIndex = ENVIRONMENTS.indexOf(deployment.environment);
	if (ENVIRONMENTS[currentIndex + 1] !== target) throw new TypeError(`deployment may only promote from ${deployment.environment} to ${ENVIRONMENTS[currentIndex + 1] ?? "no further environment"}`);
	const failures = requiredGateFailures(deployment, target);
	if (failures.length > 0) throw new TypeError(`deployment promotion blocked by gates: ${failures.map((item) => item.id).join(", ")}`);
	const transition = {
		at,
		actor,
		action: "promoted",
		fromEnvironment: deployment.environment,
		toEnvironment: target,
		gateSnapshotSha256: canonicalSha256(deployment.gates)
	};
	const { deploymentDigest: _digest, legacySourceManifestSha256: _legacy, ...body } = deployment;
	return sealDeployment({
		...clone$1(body),
		environment: target,
		status: statusFor(target),
		revision: deployment.revision + 1,
		updatedAt: at,
		transitions: [...clone$1(deployment.transitions), transition]
	});
}
//#endregion
//#region src/platform/experiment.ts
const EXPERIMENT_SUITE_SCHEMA_VERSION = "agent-experiment-suite/v1";
const RUN_RECORD_SCHEMA_VERSION = "experiment-run-record/v1";
const SCORECARD_SCHEMA_VERSION = "experiment-scorecard/v1";
const defaultClock = {
	now: () => /* @__PURE__ */ new Date(),
	monotonicMs: () => performance.now()
};
const DIGEST$2 = /^[a-f0-9]{64}$/;
const ID$2 = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
function bodyDigest$1(value, digestKey) {
	const body = { ...value };
	delete body[digestKey];
	return canonicalSha256(body);
}
function assertId$1(value, field) {
	if (!ID$2.test(value)) throw new TypeError(`${field} is invalid`);
}
function assertDigest$1(value, field) {
	if (!DIGEST$2.test(value)) throw new TypeError(`${field} must be a SHA-256 digest`);
}
function assertEvidence$1(ref) {
	if (!/^[a-z][a-z0-9.-]{1,63}$/.test(ref.type)) throw new TypeError("evidence.type is invalid");
	assertDigest$1(ref.digest, "evidence.digest");
	if (!/^\d{4}-\d{2}-\d{2}T/.test(ref.occurredAt)) throw new TypeError("evidence.occurredAt must be ISO text");
	if (!/^(?:fixture|state|repo|api|record):\/\/[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(ref.sourceRef) || ref.sourceRef.includes("..")) throw new TypeError("evidence.sourceRef must be a bounded logical reference");
}
function assertMeasurement$1(measurement, field) {
	if (measurement.status === "available") {
		if (!/^(?:provider|runner|fixture|record):\/\/[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(measurement.sourceRef)) throw new TypeError(`${field}.sourceRef is invalid`);
	} else if (!/^[a-z][a-z0-9-]{2,127}$/.test(measurement.reasonCode)) throw new TypeError(`${field}.reasonCode is invalid`);
}
function sealExperimentSuite(input) {
	if (input.schemaVersion !== "agent-experiment-suite/v1") throw new TypeError("experiment suite schemaVersion is unsupported");
	assertId$1(input.experimentId, "experimentId");
	if (!Number.isSafeInteger(input.orderSeed)) throw new TypeError("orderSeed must be a safe integer");
	if (input.seeds.length < 3 || new Set(input.seeds).size !== input.seeds.length || input.seeds.some((seed) => !Number.isSafeInteger(seed))) throw new TypeError("experiment requires at least three unique integer seeds");
	if (input.candidates.length === 0 || new Set(input.candidates.map((item) => item.candidateId)).size !== input.candidates.length) throw new TypeError("experiment candidates must be non-empty and unique");
	if (input.cases.length < 2 || new Set(input.cases.map((item) => item.caseId)).size !== input.cases.length) throw new TypeError("experiment requires at least two unique cases");
	const candidateIds = new Set(input.candidates.map((item) => item.candidateId));
	for (const candidate of input.candidates) {
		assertId$1(candidate.candidateId, "candidateId");
		assertDigest$1(candidate.implementationDigest, "candidate.implementationDigest");
		assertDigest$1(candidate.releaseDigest, "candidate.releaseDigest");
		assertDigest$1(candidate.deploymentDigest, "candidate.deploymentDigest");
		if (![
			"dev",
			"eval",
			"shadow"
		].includes(candidate.deliveryEnvironment)) throw new TypeError("Production candidates are forbidden in Experiment V1");
	}
	for (const item of input.cases) {
		assertId$1(item.caseId, "caseId");
		assertId$1(item.fixtureId, "fixtureId");
		assertDigest$1(item.fixtureDigest, "case.fixtureDigest");
		if (![
			"synthetic",
			"frozen-fixture",
			"read-only-fixture"
		].includes(item.dataBoundary)) throw new TypeError("case.dataBoundary is unsupported");
		if (Object.keys(item.expectedOutputDigests).length !== candidateIds.size || Object.keys(item.expectedOutputDigests).some((id) => !candidateIds.has(id))) throw new TypeError(`case ${item.caseId} must define one expected output digest per candidate`);
		for (const digest of Object.values(item.expectedOutputDigests)) assertDigest$1(digest, "case.expectedOutputDigest");
	}
	const body = JSON.parse(JSON.stringify(input));
	return {
		...body,
		suiteDigest: canonicalSha256(body)
	};
}
function verifyExperimentSuite(suite) {
	try {
		const { suiteDigest, ...body } = suite;
		return DIGEST$2.test(suiteDigest) && sealExperimentSuite(body).suiteDigest === suiteDigest;
	} catch {
		return false;
	}
}
function schedule(suite) {
	return suite.candidates.flatMap((candidate) => suite.cases.flatMap((item) => suite.seeds.map((seed, index) => ({
		candidate,
		case: item,
		seed,
		repeatIndex: index + 1
	})))).sort((left, right) => canonicalSha256([
		suite.orderSeed,
		left.candidate.candidateId,
		left.case.caseId,
		left.seed
	]).localeCompare(canonicalSha256([
		suite.orderSeed,
		right.candidate.candidateId,
		right.case.caseId,
		right.seed
	])));
}
function runIdFor(suiteDigest, candidateId, caseId, seed) {
	return `run-${canonicalSha256([
		suiteDigest,
		candidateId,
		caseId,
		seed
	]).slice(0, 32)}`;
}
function rounded(value) {
	return Math.max(0, Math.round(value * 1e3) / 1e3);
}
function unavailableMeasurements() {
	return {
		modelInvocations: {
			status: "unavailable",
			reasonCode: "executor-failed-before-measurement"
		},
		toolCalls: {
			status: "unavailable",
			reasonCode: "executor-failed-before-measurement"
		},
		usage: {
			status: "unavailable",
			reasonCode: "executor-failed-before-measurement"
		},
		cost: {
			status: "unavailable",
			reasonCode: "executor-failed-before-measurement"
		}
	};
}
async function runExperiment(suite, executor, clock = defaultClock) {
	if (!verifyExperimentSuite(suite)) throw new TypeError("experiment suite verification failed");
	const records = [];
	for (const item of schedule(suite)) {
		const queuedAt = clock.now().toISOString();
		const queueStart = clock.monotonicMs();
		const startedAt = clock.now().toISOString();
		const executionStart = clock.monotonicMs();
		const expectedOutputDigest = item.case.expectedOutputDigests[item.candidate.candidateId];
		if (expectedOutputDigest === void 0) throw new TypeError("expected output digest is missing");
		let execution;
		let failure;
		try {
			execution = await executor(item);
			assertMeasurement$1(execution.modelInvocations, "modelInvocations");
			assertMeasurement$1(execution.toolCalls, "toolCalls");
			assertMeasurement$1(execution.usage, "usage");
			assertMeasurement$1(execution.cost, "cost");
			for (const ref of execution.evidence) assertEvidence$1(ref);
		} catch (error) {
			failure = {
				code: "executor-error",
				messageDigest: canonicalSha256(error instanceof Error ? error.message : String(error))
			};
		}
		const executionEnd = clock.monotonicMs();
		const finishedAt = clock.now().toISOString();
		const observedAt = clock.now().toISOString();
		const outputDigest = execution === void 0 ? void 0 : canonicalSha256(execution.output);
		const hardGatePassed = execution?.hardGatePassed === true && outputDigest === expectedOutputDigest;
		const runId = runIdFor(suite.suiteDigest, item.candidate.candidateId, item.case.caseId, item.seed);
		const base = {
			schemaVersion: RUN_RECORD_SCHEMA_VERSION,
			runId,
			experimentId: suite.experimentId,
			suiteDigest: suite.suiteDigest,
			candidateId: item.candidate.candidateId,
			variant: item.candidate.variant,
			releaseId: item.candidate.releaseId,
			releaseDigest: item.candidate.releaseDigest,
			deploymentId: item.candidate.deploymentId,
			deploymentDigest: item.candidate.deploymentDigest,
			deliveryEnvironment: item.candidate.deliveryEnvironment,
			caseId: item.case.caseId,
			fixtureId: item.case.fixtureId,
			fixtureDigest: item.case.fixtureDigest,
			dataBoundary: item.case.dataBoundary,
			seed: item.seed,
			repeatIndex: item.repeatIndex,
			truth: {
				live: false,
				recorded: true,
				simulated: item.case.dataBoundary === "synthetic",
				basis: item.case.dataBoundary
			},
			lifecycle: {
				state: execution === void 0 ? "failed" : "completed",
				queuedAt,
				startedAt,
				finishedAt,
				occurredAt: finishedAt,
				observedAt
			},
			timing: {
				queueWaitMs: rounded(executionStart - queueStart),
				executionMs: rounded(executionEnd - executionStart),
				endToEndMs: rounded(executionEnd - queueStart)
			},
			status: hardGatePassed ? "passed" : "failed",
			hardGatePassed,
			...outputDigest === void 0 ? {} : { outputDigest },
			expectedOutputDigest,
			...execution === void 0 ? unavailableMeasurements() : {
				modelInvocations: execution.modelInvocations,
				toolCalls: execution.toolCalls,
				usage: execution.usage,
				cost: execution.cost
			},
			evidence: execution?.evidence ?? [],
			...failure === void 0 ? {} : { failure }
		};
		records.push({
			...base,
			recordDigest: canonicalSha256(base)
		});
	}
	return records;
}
function verifyExperimentRunRecord(record) {
	try {
		assertDigest$1(record.recordDigest, "recordDigest");
		assertDigest$1(record.suiteDigest, "suiteDigest");
		assertDigest$1(record.releaseDigest, "releaseDigest");
		assertDigest$1(record.deploymentDigest, "deploymentDigest");
		assertDigest$1(record.fixtureDigest, "fixtureDigest");
		assertDigest$1(record.expectedOutputDigest, "expectedOutputDigest");
		if (record.outputDigest !== void 0) assertDigest$1(record.outputDigest, "outputDigest");
		for (const ref of record.evidence) assertEvidence$1(ref);
		return bodyDigest$1(record, "recordDigest") === record.recordDigest;
	} catch {
		return false;
	}
}
function percentile(values, quantile) {
	if (values.length === 0) return 0;
	const ordered = [...values].sort((left, right) => left - right);
	return ordered[Math.max(0, Math.ceil(ordered.length * quantile) - 1)] ?? 0;
}
function aggregateCount$1(records, field) {
	const measurements = records.map((record) => record[field]);
	if (measurements.every((item) => item.status === "available")) return {
		status: "available",
		value: { count: measurements.reduce((sum, item) => sum + (item.status === "available" ? item.value.count : 0), 0) },
		sourceRef: "record://experiment-runs"
	};
	if (measurements.every((item) => item.status === "not-applicable")) return {
		status: "not-applicable",
		reasonCode: "all-runs-not-applicable"
	};
	return {
		status: "unavailable",
		reasonCode: "one-or-more-run-measurements-unavailable"
	};
}
function aggregateUsage$1(records) {
	if (records.every((record) => record.usage.status === "not-applicable")) return {
		status: "not-applicable",
		reasonCode: "no-model-invocation"
	};
	if (!records.every((record) => record.usage.status === "available")) return {
		status: "unavailable",
		reasonCode: "one-or-more-run-usage-measurements-unavailable"
	};
	return {
		status: "available",
		value: records.reduce((sum, record) => record.usage.status === "available" ? {
			inputTokens: sum.inputTokens + record.usage.value.inputTokens,
			cachedInputTokens: sum.cachedInputTokens + record.usage.value.cachedInputTokens,
			outputTokens: sum.outputTokens + record.usage.value.outputTokens
		} : sum, {
			inputTokens: 0,
			cachedInputTokens: 0,
			outputTokens: 0
		}),
		sourceRef: "record://experiment-runs"
	};
}
function aggregateCost$1(records) {
	if (records.every((record) => record.cost.status === "not-applicable")) return {
		status: "not-applicable",
		reasonCode: "no-billable-provider-call"
	};
	if (!records.every((record) => record.cost.status === "available")) return {
		status: "unavailable",
		reasonCode: "one-or-more-run-cost-measurements-unavailable"
	};
	const available = records.flatMap((record) => record.cost.status === "available" ? [record.cost.value] : []);
	if (new Set(available.map((item) => item.currency)).size !== 1 || available.some((item) => !/^-?[0-9]+$/.test(item.amountMinor))) return {
		status: "unavailable",
		reasonCode: "cost-units-not-aggregatable"
	};
	return {
		status: "available",
		value: {
			amountMinor: available.reduce((sum, item) => sum + BigInt(item.amountMinor), 0n).toString(),
			currency: available[0]?.currency ?? "UNKNOWN"
		},
		sourceRef: "record://experiment-runs"
	};
}
function createExperimentScorecard(suite, records, createdAt = (/* @__PURE__ */ new Date()).toISOString()) {
	if (!verifyExperimentSuite(suite)) throw new TypeError("experiment suite verification failed");
	const expectedItems = schedule(suite);
	const expectedByRunId = new Map(expectedItems.map((item) => [runIdFor(suite.suiteDigest, item.candidate.candidateId, item.case.caseId, item.seed), item]));
	const seen = /* @__PURE__ */ new Set();
	const invalid = records.some((record) => {
		const expected = expectedByRunId.get(record.runId);
		if (expected === void 0 || seen.has(record.runId)) return true;
		seen.add(record.runId);
		return !verifyExperimentRunRecord(record) || record.suiteDigest !== suite.suiteDigest || record.candidateId !== expected.candidate.candidateId || record.releaseId !== expected.candidate.releaseId || record.releaseDigest !== expected.candidate.releaseDigest || record.deploymentId !== expected.candidate.deploymentId || record.deploymentDigest !== expected.candidate.deploymentDigest || record.deliveryEnvironment !== expected.candidate.deliveryEnvironment || record.caseId !== expected.case.caseId || record.fixtureId !== expected.case.fixtureId || record.fixtureDigest !== expected.case.fixtureDigest || record.expectedOutputDigest !== expected.case.expectedOutputDigests[expected.candidate.candidateId] || record.seed !== expected.seed || record.repeatIndex !== expected.repeatIndex;
	});
	if (records.length !== expectedItems.length || seen.size !== expectedItems.length || invalid) throw new TypeError("experiment records are incomplete or invalid");
	const candidates = suite.candidates.map((candidate) => {
		const selected = records.filter((record) => record.candidateId === candidate.candidateId);
		const stable = suite.cases.every((item) => new Set(selected.filter((record) => record.caseId === item.caseId).map((record) => record.outputDigest)).size === 1);
		const passed = selected.filter((record) => record.status === "passed").length;
		return {
			candidateId: candidate.candidateId,
			variant: candidate.variant,
			runCount: selected.length,
			passed,
			failed: selected.length - passed,
			hardGatePassRate: selected.length === 0 ? 0 : passed / selected.length,
			deterministicHashStable: stable,
			p50ExecutionMs: percentile(selected.map((record) => record.timing.executionMs), .5),
			p95ExecutionMs: percentile(selected.map((record) => record.timing.executionMs), .95),
			modelInvocations: aggregateCount$1(selected, "modelInvocations"),
			toolCalls: aggregateCount$1(selected, "toolCalls"),
			usage: aggregateUsage$1(selected),
			cost: aggregateCost$1(selected)
		};
	});
	const automaticPassed = candidates.every((candidate) => candidate.failed === 0 && candidate.deterministicHashStable);
	const body = {
		schemaVersion: SCORECARD_SCHEMA_VERSION,
		experimentId: suite.experimentId,
		suiteDigest: suite.suiteDigest,
		createdAt,
		runCount: records.length,
		candidates,
		gates: [
			{
				id: "experiment.automatic",
				status: automaticPassed ? "passed" : "blocked",
				reason: automaticPassed ? "all seeded fixture runs passed and output digests were stable" : "one or more fixture runs failed or varied"
			},
			{
				id: "probe.production-read-only",
				status: "deferred",
				reason: "Production read-only probe is outside Phase 1 authorization"
			},
			{
				id: "review.human-blind",
				status: "deferred",
				reason: "independent blind review has not been performed"
			},
			{
				id: "scorecard.shadow-7-14d",
				status: "deferred",
				reason: "longitudinal Shadow observation has not been performed"
			},
			{
				id: "promotion.production",
				status: "blocked",
				reason: "Production promotion is forbidden until every deferred gate is independently satisfied"
			}
		],
		productionPromotionAllowed: false
	};
	return {
		...body,
		scorecardDigest: canonicalSha256(body)
	};
}
function verifyExperimentScorecard(scorecard) {
	return DIGEST$2.test(scorecard.scorecardDigest) && bodyDigest$1(scorecard, "scorecardDigest") === scorecard.scorecardDigest && scorecard.productionPromotionAllowed === false;
}
//#endregion
//#region src/platform/handoff.ts
const SANITIZED_ENVELOPE_SCHEMA_VERSION = "sanitized-envelope/v1";
const FORBIDDEN_KEYS = /* @__PURE__ */ new Set([
	"prompt",
	"response",
	"finalresponse",
	"a2amessage",
	"authorization",
	"cookie",
	"token",
	"secret",
	"password",
	"credential",
	"bearer",
	"rawinput",
	"rawoutput",
	"rawlog"
]);
const FORBIDDEN_VALUE_PATTERNS = [
	[/\bBearer\s+[A-Za-z0-9._~-]+/i, "bearer credential"],
	[/\bsk-[A-Za-z0-9_-]{16,}\b/i, "credential-like value"],
	[/\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|secret)\s*[=:]\s*["']?[A-Za-z0-9._~-]{12,}/i, "credential-like value"],
	[/\/Users\/[^/\s]+\//, "absolute user path"],
	[/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/, "private key material"]
];
function walk(value, path, findings) {
	if (Array.isArray(value)) {
		value.forEach((item, index) => walk(item, `${path}[${index}]`, findings));
		return;
	}
	if (typeof value !== "object" || value === null) {
		if (typeof value === "string") {
			for (const [pattern, reason] of FORBIDDEN_VALUE_PATTERNS) if (pattern.test(value)) findings.push({
				path,
				reason
			});
		}
		return;
	}
	for (const [key, item] of Object.entries(value)) {
		const child = path.length === 0 ? key : `${path}.${key}`;
		const normalizedKey = key.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
		if (FORBIDDEN_KEYS.has(normalizedKey) || /^(?:api|access|auth|refresh|session|private)(?:key|token|secret|password|credential)$/.test(normalizedKey)) findings.push({
			path: child,
			reason: "forbidden field"
		});
		walk(item, child, findings);
	}
}
function scanSanitizedPayload(value) {
	const findings = [];
	walk(value, "", findings);
	return findings;
}
function sealSanitizedEnvelope(input) {
	if (!/^[a-z][a-z0-9.-]{1,127}$/.test(input.kind)) throw new TypeError("envelope kind is invalid");
	if (!/^\d{4}-\d{2}-\d{2}T/.test(input.occurredAt) || !/^\d{4}-\d{2}-\d{2}T/.test(input.observedAt)) throw new TypeError("envelope timestamps must be ISO text");
	const findings = scanSanitizedPayload(input.payload);
	if (findings.length > 0) throw new TypeError(`sanitized payload rejected at ${findings.map((item) => `${item.path}:${item.reason}`).join(", ")}`);
	const payload = JSON.parse(JSON.stringify(input.payload));
	return {
		schemaVersion: SANITIZED_ENVELOPE_SCHEMA_VERSION,
		kind: input.kind,
		occurredAt: input.occurredAt,
		observedAt: input.observedAt,
		payload,
		payloadDigest: canonicalSha256(payload)
	};
}
function verifySanitizedEnvelope(envelope) {
	return envelope.schemaVersion === "sanitized-envelope/v1" && /^[a-f0-9]{64}$/.test(envelope.payloadDigest) && canonicalSha256(envelope.payload) === envelope.payloadDigest && scanSanitizedPayload(envelope).length === 0;
}
//#endregion
//#region src/platform/native-contract.ts
const NATIVE_BUNDLE_SCHEMA_ID = "https://aibaji.local/schemas/experiment-shadow-loop-native-bundle-1.0.0.json";
const NATIVE_BUNDLE_SCHEMA_VERSION = "aibaji-experiment-shadow-loop/1.0.0";
const NATIVE_BUNDLE_KIND = "aibaji.experiment-shadow-loop";
const NATIVE_TRANSFER_MANIFEST_SCHEMA_VERSION = "aibaji-native-transfer-manifest/1.0.0";
const REQUIRED_NATIVE_TRANSFER_EXCLUSIONS = [
	"absolute-user-paths",
	"business-log-content",
	"credentials",
	"live-runtime-state",
	"production-promotion",
	"raw-prompts",
	"raw-responses"
];
var NativeContractError = class extends TypeError {
	path;
	reason;
	constructor(path, reason) {
		super(`${path}: ${reason}`);
		this.path = path;
		this.reason = reason;
		this.name = "NativeContractError";
	}
};
const DIGEST$1 = /^[a-f0-9]{64}$/;
const ID$1 = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const LOGICAL_REF$1 = /^(?:fixture|state|repo|api|record|runner):\/\/[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/;
const RELATIVE_PATH$1 = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[a-zA-Z0-9._/-]+$/;
function fail$1(path, reason) {
	throw new NativeContractError(path, reason);
}
function objectAt(value, path, required, optional = []) {
	if (typeof value !== "object" || value === null || Array.isArray(value)) fail$1(path, "must be an object");
	const result = value;
	const allowed = /* @__PURE__ */ new Set([...required, ...optional]);
	const unknown = Object.keys(result).filter((key) => !allowed.has(key));
	if (unknown.length > 0) fail$1(path, `unknown field ${unknown[0]}`);
	const missing = required.filter((key) => !Object.hasOwn(result, key));
	if (missing.length > 0) fail$1(path, `missing field ${missing[0]}`);
	return result;
}
function dynamicObjectAt(value, path) {
	if (typeof value !== "object" || value === null || Array.isArray(value)) fail$1(path, "must be an object");
	return value;
}
function arrayAt(value, path, minimum = 0) {
	if (!Array.isArray(value) || value.length < minimum) fail$1(path, `must be an array with at least ${minimum} item(s)`);
	return value;
}
function stringAt(value, path) {
	if (typeof value !== "string" || value.length === 0) fail$1(path, "must be a non-empty string");
	return value;
}
function booleanAt(value, path) {
	if (typeof value !== "boolean") fail$1(path, "must be a boolean");
	return value;
}
function numberAt(value, path, integer = false) {
	if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || integer && !Number.isSafeInteger(value)) fail$1(path, integer ? "must be a non-negative safe integer" : "must be a non-negative finite number");
	return value;
}
function literalAt(value, path, expected) {
	if (value !== expected) fail$1(path, `must equal ${String(expected)}`);
	return expected;
}
function enumAt(value, path, allowed) {
	if (typeof value !== "string" || !allowed.includes(value)) fail$1(path, `must be one of ${allowed.join(", ")}`);
	return value;
}
function digestAt(value, path) {
	const result = stringAt(value, path);
	if (!DIGEST$1.test(result)) fail$1(path, "must be a lowercase SHA-256 digest");
	return result;
}
function idAt(value, path) {
	const result = stringAt(value, path);
	if (!ID$1.test(result)) fail$1(path, "must be a bounded identifier");
	return result;
}
function isoAt(value, path) {
	const result = stringAt(value, path);
	if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(result) || !Number.isFinite(Date.parse(result))) fail$1(path, "must be a canonical UTC timestamp");
	return result;
}
function relativePathAt(value, path) {
	const result = stringAt(value, path);
	if (!RELATIVE_PATH$1.test(result)) fail$1(path, "must be a bounded relative path");
	return result;
}
function assertEvidence(value, path) {
	const item = objectAt(value, path, [
		"type",
		"digest",
		"occurredAt",
		"sourceRef"
	]);
	if (!/^[a-z][a-z0-9.-]{1,63}$/.test(stringAt(item.type, `${path}.type`))) fail$1(`${path}.type`, "is invalid");
	digestAt(item.digest, `${path}.digest`);
	isoAt(item.occurredAt, `${path}.occurredAt`);
	const sourceRef = stringAt(item.sourceRef, `${path}.sourceRef`);
	if (!LOGICAL_REF$1.test(sourceRef) || sourceRef.includes("..")) fail$1(`${path}.sourceRef`, "must be a bounded logical reference");
}
function assertTruth$1(value, path) {
	const truth = objectAt(value, path, [
		"live",
		"recorded",
		"simulated",
		"basis"
	]);
	literalAt(truth.live, `${path}.live`, false);
	literalAt(truth.recorded, `${path}.recorded`, true);
	if (booleanAt(truth.simulated, `${path}.simulated`) !== (enumAt(truth.basis, `${path}.basis`, [
		"synthetic",
		"frozen-fixture",
		"read-only-fixture"
	]) === "synthetic")) fail$1(path, "simulated must agree with basis");
}
function assertMeasurement(value, path, shape) {
	const base = objectAt(value, path, ["status"], [
		"value",
		"sourceRef",
		"reasonCode"
	]);
	if (enumAt(base.status, `${path}.status`, [
		"available",
		"unavailable",
		"not-applicable"
	]) === "available") {
		objectAt(value, path, [
			"status",
			"value",
			"sourceRef"
		]);
		const sourceRef = stringAt(base.sourceRef, `${path}.sourceRef`);
		if (!/^(?:provider|runner|fixture|record):\/\/[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(sourceRef)) fail$1(`${path}.sourceRef`, "is invalid");
		if (shape === "count") numberAt(objectAt(base.value, `${path}.value`, ["count"]).count, `${path}.value.count`, true);
		else if (shape === "tool-run") {
			const item = objectAt(base.value, `${path}.value`, ["count", "names"]);
			numberAt(item.count, `${path}.value.count`, true);
			arrayAt(item.names, `${path}.value.names`).forEach((name, index) => stringAt(name, `${path}.value.names[${index}]`));
		} else if (shape === "usage") {
			const item = objectAt(base.value, `${path}.value`, [
				"inputTokens",
				"cachedInputTokens",
				"outputTokens"
			]);
			numberAt(item.inputTokens, `${path}.value.inputTokens`, true);
			numberAt(item.cachedInputTokens, `${path}.value.cachedInputTokens`, true);
			numberAt(item.outputTokens, `${path}.value.outputTokens`, true);
		} else {
			const item = objectAt(base.value, `${path}.value`, ["amountMinor", "currency"]);
			if (!/^-?[0-9]+$/.test(stringAt(item.amountMinor, `${path}.value.amountMinor`))) fail$1(`${path}.value.amountMinor`, "must be an integer string");
			if (!/^[A-Z][A-Z0-9]{2,11}$/.test(stringAt(item.currency, `${path}.value.currency`))) fail$1(`${path}.value.currency`, "is invalid");
		}
	} else {
		objectAt(value, path, ["status", "reasonCode"]);
		if (!/^[a-z][a-z0-9-]{2,127}$/.test(stringAt(base.reasonCode, `${path}.reasonCode`))) fail$1(`${path}.reasonCode`, "is invalid");
	}
}
function assertRelease(value, path) {
	const release = objectAt(value, path, [
		"schemaVersion",
		"releaseId",
		"agentId",
		"version",
		"policyVersion",
		"createdAt",
		"sourceRevision",
		"identity",
		"artifacts",
		"releaseDigest"
	]);
	literalAt(release.schemaVersion, `${path}.schemaVersion`, "agent-release/v1");
	idAt(release.releaseId, `${path}.releaseId`);
	idAt(release.agentId, `${path}.agentId`);
	stringAt(release.version, `${path}.version`);
	literalAt(release.policyVersion, `${path}.policyVersion`, "agent-delivery/v1");
	isoAt(release.createdAt, `${path}.createdAt`);
	if (!/^[a-f0-9]{40,64}$/.test(stringAt(release.sourceRevision, `${path}.sourceRevision`))) fail$1(`${path}.sourceRevision`, "must be a Git revision");
	const identity = objectAt(release.identity, `${path}.identity`, [
		"sourceSha256",
		"configSha256",
		"harnessSha256",
		"toolContractSha256",
		"toolImplementations",
		"runnerKind",
		"provider",
		"model",
		"permissionMode",
		"externalNetwork"
	]);
	for (const key of [
		"sourceSha256",
		"configSha256",
		"harnessSha256",
		"toolContractSha256"
	]) digestAt(identity[key], `${path}.identity.${key}`);
	arrayAt(identity.toolImplementations, `${path}.identity.toolImplementations`, 1).forEach((entry, index) => {
		const item = objectAt(entry, `${path}.identity.toolImplementations[${index}]`, [
			"name",
			"path",
			"sha256"
		]);
		idAt(item.name, `${path}.identity.toolImplementations[${index}].name`);
		relativePathAt(item.path, `${path}.identity.toolImplementations[${index}].path`);
		digestAt(item.sha256, `${path}.identity.toolImplementations[${index}].sha256`);
	});
	stringAt(identity.runnerKind, `${path}.identity.runnerKind`);
	stringAt(identity.provider, `${path}.identity.provider`);
	stringAt(identity.model, `${path}.identity.model`);
	literalAt(identity.permissionMode, `${path}.identity.permissionMode`, "read-only");
	literalAt(identity.externalNetwork, `${path}.identity.externalNetwork`, false);
	arrayAt(release.artifacts, `${path}.artifacts`, 1).forEach((entry, index) => {
		const item = objectAt(entry, `${path}.artifacts[${index}]`, [
			"kind",
			"version",
			"path",
			"sha256"
		]);
		enumAt(item.kind, `${path}.artifacts[${index}].kind`, [
			"requirements",
			"design",
			"evaluation"
		]);
		stringAt(item.version, `${path}.artifacts[${index}].version`);
		relativePathAt(item.path, `${path}.artifacts[${index}].path`);
		digestAt(item.sha256, `${path}.artifacts[${index}].sha256`);
	});
	digestAt(release.releaseDigest, `${path}.releaseDigest`);
}
function assertVerification(value, path) {
	const item = objectAt(value, path, [
		"id",
		"kind",
		"status",
		"evidenceSha256",
		"recordedAt",
		"recordedBy"
	], ["command", "note"]);
	idAt(item.id, `${path}.id`);
	stringAt(item.kind, `${path}.kind`);
	enumAt(item.status, `${path}.status`, ["passed", "failed"]);
	digestAt(item.evidenceSha256, `${path}.evidenceSha256`);
	isoAt(item.recordedAt, `${path}.recordedAt`);
	stringAt(item.recordedBy, `${path}.recordedBy`);
	if (item.command !== void 0) stringAt(item.command, `${path}.command`);
	if (item.note !== void 0) stringAt(item.note, `${path}.note`);
}
function assertDeploymentGate(value, path) {
	const item = objectAt(value, path, [
		"id",
		"requiredFrom",
		"status",
		"reason"
	], ["evidenceRef"]);
	idAt(item.id, `${path}.id`);
	enumAt(item.requiredFrom, `${path}.requiredFrom`, [
		"eval",
		"shadow",
		"production"
	]);
	enumAt(item.status, `${path}.status`, [
		"passed",
		"failed",
		"pending"
	]);
	stringAt(item.reason, `${path}.reason`);
	if (item.evidenceRef !== void 0) stringAt(item.evidenceRef, `${path}.evidenceRef`);
}
function assertTransition(value, path) {
	const item = objectAt(value, path, [
		"at",
		"actor",
		"action"
	], [
		"fromEnvironment",
		"toEnvironment",
		"noteHash",
		"gateSnapshotSha256"
	]);
	isoAt(item.at, `${path}.at`);
	stringAt(item.actor, `${path}.actor`);
	enumAt(item.action, `${path}.action`, [
		"created",
		"superseded",
		"verification-recorded",
		"promoted",
		"promotion-rejected",
		"frozen",
		"rollback"
	]);
	if (item.fromEnvironment !== void 0) enumAt(item.fromEnvironment, `${path}.fromEnvironment`, [
		"dev",
		"eval",
		"shadow"
	]);
	if (item.toEnvironment !== void 0) enumAt(item.toEnvironment, `${path}.toEnvironment`, [
		"dev",
		"eval",
		"shadow"
	]);
	if (item.noteHash !== void 0) digestAt(item.noteHash, `${path}.noteHash`);
	if (item.gateSnapshotSha256 !== void 0) digestAt(item.gateSnapshotSha256, `${path}.gateSnapshotSha256`);
}
function assertDeployment(value, path) {
	const deployment = objectAt(value, path, [
		"schemaVersion",
		"deploymentId",
		"releaseId",
		"releaseDigest",
		"agentId",
		"policyVersion",
		"environment",
		"status",
		"active",
		"revision",
		"createdAt",
		"updatedAt",
		"verifications",
		"gates",
		"transitions",
		"deploymentDigest"
	], [
		"benchmarkRunId",
		"probeTaskId",
		"frozenReason",
		"legacySourceManifestSha256"
	]);
	literalAt(deployment.schemaVersion, `${path}.schemaVersion`, "agent-deployment/v1");
	idAt(deployment.deploymentId, `${path}.deploymentId`);
	idAt(deployment.releaseId, `${path}.releaseId`);
	digestAt(deployment.releaseDigest, `${path}.releaseDigest`);
	idAt(deployment.agentId, `${path}.agentId`);
	literalAt(deployment.policyVersion, `${path}.policyVersion`, "agent-delivery/v1");
	enumAt(deployment.environment, `${path}.environment`, [
		"dev",
		"eval",
		"shadow"
	]);
	enumAt(deployment.status, `${path}.status`, [
		"draft",
		"trial",
		"canary",
		"frozen",
		"retired"
	]);
	literalAt(deployment.active, `${path}.active`, false);
	if (numberAt(deployment.revision, `${path}.revision`, true) < 1) fail$1(`${path}.revision`, "must be at least 1");
	isoAt(deployment.createdAt, `${path}.createdAt`);
	isoAt(deployment.updatedAt, `${path}.updatedAt`);
	arrayAt(deployment.verifications, `${path}.verifications`).forEach((item, index) => assertVerification(item, `${path}.verifications[${index}]`));
	arrayAt(deployment.gates, `${path}.gates`, 1).forEach((item, index) => assertDeploymentGate(item, `${path}.gates[${index}]`));
	arrayAt(deployment.transitions, `${path}.transitions`, 1).forEach((item, index) => assertTransition(item, `${path}.transitions[${index}]`));
	if (deployment.benchmarkRunId !== void 0) idAt(deployment.benchmarkRunId, `${path}.benchmarkRunId`);
	if (deployment.probeTaskId !== void 0) idAt(deployment.probeTaskId, `${path}.probeTaskId`);
	if (deployment.frozenReason !== void 0) stringAt(deployment.frozenReason, `${path}.frozenReason`);
	if (deployment.legacySourceManifestSha256 !== void 0) digestAt(deployment.legacySourceManifestSha256, `${path}.legacySourceManifestSha256`);
	digestAt(deployment.deploymentDigest, `${path}.deploymentDigest`);
}
function assertSuite(value, path) {
	const suite = objectAt(value, path, [
		"schemaVersion",
		"experimentId",
		"orderSeed",
		"seeds",
		"candidates",
		"cases",
		"suiteDigest"
	]);
	literalAt(suite.schemaVersion, `${path}.schemaVersion`, "agent-experiment-suite/v1");
	idAt(suite.experimentId, `${path}.experimentId`);
	numberAt(suite.orderSeed, `${path}.orderSeed`, true);
	arrayAt(suite.seeds, `${path}.seeds`, 3).forEach((seed, index) => numberAt(seed, `${path}.seeds[${index}]`, true));
	arrayAt(suite.candidates, `${path}.candidates`, 1).forEach((entry, index) => {
		const item = objectAt(entry, `${path}.candidates[${index}]`, [
			"candidateId",
			"variant",
			"implementationDigest",
			"releaseId",
			"releaseDigest",
			"deploymentId",
			"deploymentDigest",
			"deliveryEnvironment"
		]);
		idAt(item.candidateId, `${path}.candidates[${index}].candidateId`);
		stringAt(item.variant, `${path}.candidates[${index}].variant`);
		digestAt(item.implementationDigest, `${path}.candidates[${index}].implementationDigest`);
		idAt(item.releaseId, `${path}.candidates[${index}].releaseId`);
		digestAt(item.releaseDigest, `${path}.candidates[${index}].releaseDigest`);
		idAt(item.deploymentId, `${path}.candidates[${index}].deploymentId`);
		digestAt(item.deploymentDigest, `${path}.candidates[${index}].deploymentDigest`);
		enumAt(item.deliveryEnvironment, `${path}.candidates[${index}].deliveryEnvironment`, [
			"dev",
			"eval",
			"shadow"
		]);
	});
	arrayAt(suite.cases, `${path}.cases`, 2).forEach((entry, index) => {
		const item = objectAt(entry, `${path}.cases[${index}]`, [
			"caseId",
			"fixtureId",
			"fixtureDigest",
			"dataBoundary",
			"expectedOutputDigests"
		]);
		idAt(item.caseId, `${path}.cases[${index}].caseId`);
		idAt(item.fixtureId, `${path}.cases[${index}].fixtureId`);
		digestAt(item.fixtureDigest, `${path}.cases[${index}].fixtureDigest`);
		enumAt(item.dataBoundary, `${path}.cases[${index}].dataBoundary`, [
			"synthetic",
			"frozen-fixture",
			"read-only-fixture"
		]);
		const expected = dynamicObjectAt(item.expectedOutputDigests, `${path}.cases[${index}].expectedOutputDigests`);
		if (Object.keys(expected).length === 0) fail$1(`${path}.cases[${index}].expectedOutputDigests`, "must not be empty");
		for (const [candidateId, digest] of Object.entries(expected)) {
			idAt(candidateId, `${path}.cases[${index}].expectedOutputDigests key`);
			digestAt(digest, `${path}.cases[${index}].expectedOutputDigests.${candidateId}`);
		}
	});
	digestAt(suite.suiteDigest, `${path}.suiteDigest`);
}
function assertRunRecord(value, path) {
	const record = objectAt(value, path, [
		"schemaVersion",
		"runId",
		"experimentId",
		"suiteDigest",
		"candidateId",
		"variant",
		"releaseId",
		"releaseDigest",
		"deploymentId",
		"deploymentDigest",
		"deliveryEnvironment",
		"caseId",
		"fixtureId",
		"fixtureDigest",
		"dataBoundary",
		"seed",
		"repeatIndex",
		"truth",
		"lifecycle",
		"timing",
		"status",
		"hardGatePassed",
		"expectedOutputDigest",
		"modelInvocations",
		"toolCalls",
		"usage",
		"cost",
		"evidence",
		"recordDigest"
	], ["outputDigest", "failure"]);
	literalAt(record.schemaVersion, `${path}.schemaVersion`, "experiment-run-record/v1");
	idAt(record.runId, `${path}.runId`);
	idAt(record.experimentId, `${path}.experimentId`);
	digestAt(record.suiteDigest, `${path}.suiteDigest`);
	idAt(record.candidateId, `${path}.candidateId`);
	stringAt(record.variant, `${path}.variant`);
	idAt(record.releaseId, `${path}.releaseId`);
	digestAt(record.releaseDigest, `${path}.releaseDigest`);
	idAt(record.deploymentId, `${path}.deploymentId`);
	digestAt(record.deploymentDigest, `${path}.deploymentDigest`);
	enumAt(record.deliveryEnvironment, `${path}.deliveryEnvironment`, [
		"dev",
		"eval",
		"shadow"
	]);
	idAt(record.caseId, `${path}.caseId`);
	idAt(record.fixtureId, `${path}.fixtureId`);
	digestAt(record.fixtureDigest, `${path}.fixtureDigest`);
	enumAt(record.dataBoundary, `${path}.dataBoundary`, [
		"synthetic",
		"frozen-fixture",
		"read-only-fixture"
	]);
	numberAt(record.seed, `${path}.seed`, true);
	if (numberAt(record.repeatIndex, `${path}.repeatIndex`, true) < 1) fail$1(`${path}.repeatIndex`, "must be at least 1");
	assertTruth$1(record.truth, `${path}.truth`);
	const lifecycle = objectAt(record.lifecycle, `${path}.lifecycle`, [
		"state",
		"queuedAt",
		"startedAt",
		"finishedAt",
		"occurredAt",
		"observedAt"
	]);
	enumAt(lifecycle.state, `${path}.lifecycle.state`, ["completed", "failed"]);
	for (const key of [
		"queuedAt",
		"startedAt",
		"finishedAt",
		"occurredAt",
		"observedAt"
	]) isoAt(lifecycle[key], `${path}.lifecycle.${key}`);
	const timing = objectAt(record.timing, `${path}.timing`, [
		"queueWaitMs",
		"executionMs",
		"endToEndMs"
	]);
	for (const key of [
		"queueWaitMs",
		"executionMs",
		"endToEndMs"
	]) numberAt(timing[key], `${path}.timing.${key}`);
	enumAt(record.status, `${path}.status`, ["passed", "failed"]);
	booleanAt(record.hardGatePassed, `${path}.hardGatePassed`);
	if (record.outputDigest !== void 0) digestAt(record.outputDigest, `${path}.outputDigest`);
	digestAt(record.expectedOutputDigest, `${path}.expectedOutputDigest`);
	assertMeasurement(record.modelInvocations, `${path}.modelInvocations`, "count");
	assertMeasurement(record.toolCalls, `${path}.toolCalls`, "tool-run");
	assertMeasurement(record.usage, `${path}.usage`, "usage");
	assertMeasurement(record.cost, `${path}.cost`, "cost");
	arrayAt(record.evidence, `${path}.evidence`).forEach((item, index) => assertEvidence(item, `${path}.evidence[${index}]`));
	if (record.failure !== void 0) {
		const failure = objectAt(record.failure, `${path}.failure`, ["code", "messageDigest"]);
		idAt(failure.code, `${path}.failure.code`);
		digestAt(failure.messageDigest, `${path}.failure.messageDigest`);
	}
	digestAt(record.recordDigest, `${path}.recordDigest`);
}
function assertScorecard(value, path) {
	const scorecard = objectAt(value, path, [
		"schemaVersion",
		"experimentId",
		"suiteDigest",
		"createdAt",
		"runCount",
		"candidates",
		"gates",
		"productionPromotionAllowed",
		"scorecardDigest"
	]);
	literalAt(scorecard.schemaVersion, `${path}.schemaVersion`, "experiment-scorecard/v1");
	idAt(scorecard.experimentId, `${path}.experimentId`);
	digestAt(scorecard.suiteDigest, `${path}.suiteDigest`);
	isoAt(scorecard.createdAt, `${path}.createdAt`);
	numberAt(scorecard.runCount, `${path}.runCount`, true);
	arrayAt(scorecard.candidates, `${path}.candidates`, 1).forEach((entry, index) => {
		const item = objectAt(entry, `${path}.candidates[${index}]`, [
			"candidateId",
			"variant",
			"runCount",
			"passed",
			"failed",
			"hardGatePassRate",
			"deterministicHashStable",
			"p50ExecutionMs",
			"p95ExecutionMs",
			"modelInvocations",
			"toolCalls",
			"usage",
			"cost"
		]);
		idAt(item.candidateId, `${path}.candidates[${index}].candidateId`);
		stringAt(item.variant, `${path}.candidates[${index}].variant`);
		for (const key of [
			"runCount",
			"passed",
			"failed"
		]) numberAt(item[key], `${path}.candidates[${index}].${key}`, true);
		if (numberAt(item.hardGatePassRate, `${path}.candidates[${index}].hardGatePassRate`) > 1) fail$1(`${path}.candidates[${index}].hardGatePassRate`, "must not exceed 1");
		booleanAt(item.deterministicHashStable, `${path}.candidates[${index}].deterministicHashStable`);
		numberAt(item.p50ExecutionMs, `${path}.candidates[${index}].p50ExecutionMs`);
		numberAt(item.p95ExecutionMs, `${path}.candidates[${index}].p95ExecutionMs`);
		assertMeasurement(item.modelInvocations, `${path}.candidates[${index}].modelInvocations`, "count");
		assertMeasurement(item.toolCalls, `${path}.candidates[${index}].toolCalls`, "count");
		assertMeasurement(item.usage, `${path}.candidates[${index}].usage`, "usage");
		assertMeasurement(item.cost, `${path}.candidates[${index}].cost`, "cost");
	});
	arrayAt(scorecard.gates, `${path}.gates`, 1).forEach((entry, index) => {
		const item = objectAt(entry, `${path}.gates[${index}]`, [
			"id",
			"status",
			"reason"
		]);
		idAt(item.id, `${path}.gates[${index}].id`);
		enumAt(item.status, `${path}.gates[${index}].status`, [
			"passed",
			"blocked",
			"deferred"
		]);
		stringAt(item.reason, `${path}.gates[${index}].reason`);
	});
	literalAt(scorecard.productionPromotionAllowed, `${path}.productionPromotionAllowed`, false);
	digestAt(scorecard.scorecardDigest, `${path}.scorecardDigest`);
}
function assertEnvelopeShape(value) {
	const envelope = objectAt(value, "$", [
		"schemaVersion",
		"kind",
		"occurredAt",
		"observedAt",
		"payload",
		"payloadDigest"
	]);
	literalAt(envelope.schemaVersion, "$.schemaVersion", "sanitized-envelope/v1");
	literalAt(envelope.kind, "$.kind", NATIVE_BUNDLE_KIND);
	isoAt(envelope.occurredAt, "$.occurredAt");
	isoAt(envelope.observedAt, "$.observedAt");
	digestAt(envelope.payloadDigest, "$.payloadDigest");
	const payload = objectAt(envelope.payload, "$.payload", [
		"bundleSchemaVersion",
		"classification",
		"truth",
		"executor",
		"release",
		"deployment",
		"experiment",
		"usageCost",
		"blockers",
		"evidence"
	]);
	literalAt(payload.bundleSchemaVersion, "$.payload.bundleSchemaVersion", NATIVE_BUNDLE_SCHEMA_VERSION);
	literalAt(payload.classification, "$.payload.classification", "sanitized-offline-record");
	assertTruth$1(payload.truth, "$.payload.truth");
	const executor = objectAt(payload.executor, "$.payload.executor", [
		"executorId",
		"health",
		"capabilities"
	]);
	idAt(executor.executorId, "$.payload.executor.executorId");
	const health = objectAt(executor.health, "$.payload.executor.health", [
		"status",
		"basis",
		"completedRunCount"
	]);
	enumAt(health.status, "$.payload.executor.health.status", ["ready-at-recording", "degraded-at-recording"]);
	stringAt(health.basis, "$.payload.executor.health.basis");
	numberAt(health.completedRunCount, "$.payload.executor.health.completedRunCount", true);
	const capabilities = objectAt(executor.capabilities, "$.payload.executor.capabilities", [
		"deterministicReplay",
		"externalNetwork",
		"writes",
		"productionData",
		"modelInvocation"
	]);
	literalAt(capabilities.deterministicReplay, "$.payload.executor.capabilities.deterministicReplay", true);
	literalAt(capabilities.externalNetwork, "$.payload.executor.capabilities.externalNetwork", false);
	literalAt(capabilities.writes, "$.payload.executor.capabilities.writes", false);
	literalAt(capabilities.productionData, "$.payload.executor.capabilities.productionData", false);
	booleanAt(capabilities.modelInvocation, "$.payload.executor.capabilities.modelInvocation");
	assertRelease(payload.release, "$.payload.release");
	assertDeployment(payload.deployment, "$.payload.deployment");
	const experiment = objectAt(payload.experiment, "$.payload.experiment", [
		"suite",
		"runRecords",
		"scorecard"
	]);
	assertSuite(experiment.suite, "$.payload.experiment.suite");
	arrayAt(experiment.runRecords, "$.payload.experiment.runRecords", 1).forEach((item, index) => assertRunRecord(item, `$.payload.experiment.runRecords[${index}]`));
	assertScorecard(experiment.scorecard, "$.payload.experiment.scorecard");
	const usageCost = objectAt(payload.usageCost, "$.payload.usageCost", [
		"modelInvocations",
		"usage",
		"cost"
	]);
	assertMeasurement(usageCost.modelInvocations, "$.payload.usageCost.modelInvocations", "count");
	assertMeasurement(usageCost.usage, "$.payload.usageCost.usage", "usage");
	assertMeasurement(usageCost.cost, "$.payload.usageCost.cost", "cost");
	arrayAt(payload.blockers, "$.payload.blockers", 1).forEach((entry, index) => {
		const item = objectAt(entry, `$.payload.blockers[${index}]`, [
			"id",
			"status",
			"reason"
		]);
		idAt(item.id, `$.payload.blockers[${index}].id`);
		enumAt(item.status, `$.payload.blockers[${index}].status`, ["blocked", "deferred"]);
		stringAt(item.reason, `$.payload.blockers[${index}].reason`);
	});
	arrayAt(payload.evidence, "$.payload.evidence", 1).forEach((item, index) => assertEvidence(item, `$.payload.evidence[${index}]`));
	return value;
}
function hashBytes$1(value) {
	return createHash("sha256").update(value).digest("hex");
}
function canonicalEqual(left, right) {
	return canonicalSha256(left) === canonicalSha256(right);
}
function expectedRunId(suiteDigest, candidateId, caseId, seed) {
	return `run-${canonicalSha256([
		suiteDigest,
		candidateId,
		caseId,
		seed
	]).slice(0, 32)}`;
}
function expectedUsageCost(records) {
	const model = records.map((record) => record.modelInvocations);
	const modelInvocations = model.every((item) => item.status === "available") ? {
		status: "available",
		value: { count: model.reduce((sum, item) => sum + (item.status === "available" ? item.value.count : 0), 0) },
		sourceRef: "record://experiment-runs"
	} : model.every((item) => item.status === "not-applicable") ? {
		status: "not-applicable",
		reasonCode: "all-runs-not-applicable"
	} : {
		status: "unavailable",
		reasonCode: "one-or-more-run-measurements-unavailable"
	};
	const usage = records.map((record) => record.usage);
	const usageAggregate = usage.every((item) => item.status === "not-applicable") ? {
		status: "not-applicable",
		reasonCode: "no-model-invocation"
	} : usage.every((item) => item.status === "available") ? {
		status: "available",
		value: usage.reduce((sum, item) => item.status === "available" ? {
			inputTokens: sum.inputTokens + item.value.inputTokens,
			cachedInputTokens: sum.cachedInputTokens + item.value.cachedInputTokens,
			outputTokens: sum.outputTokens + item.value.outputTokens
		} : sum, {
			inputTokens: 0,
			cachedInputTokens: 0,
			outputTokens: 0
		}),
		sourceRef: "record://experiment-runs"
	} : {
		status: "unavailable",
		reasonCode: "one-or-more-run-usage-measurements-unavailable"
	};
	const costs = records.map((record) => record.cost);
	let costAggregate;
	if (costs.every((item) => item.status === "not-applicable")) costAggregate = {
		status: "not-applicable",
		reasonCode: "no-billable-provider-call"
	};
	else if (costs.every((item) => item.status === "available")) {
		const values = costs.flatMap((item) => item.status === "available" ? [item.value] : []);
		if (new Set(values.map((item) => item.currency)).size === 1 && values.every((item) => /^-?[0-9]+$/.test(item.amountMinor))) costAggregate = {
			status: "available",
			value: {
				amountMinor: values.reduce((sum, item) => sum + BigInt(item.amountMinor), 0n).toString(),
				currency: values[0]?.currency ?? "UNKNOWN"
			},
			sourceRef: "record://experiment-runs"
		};
		else costAggregate = {
			status: "unavailable",
			reasonCode: "cost-units-not-aggregatable"
		};
	} else costAggregate = {
		status: "unavailable",
		reasonCode: "one-or-more-run-cost-measurements-unavailable"
	};
	return {
		modelInvocations,
		usage: usageAggregate,
		cost: costAggregate
	};
}
function assertNativeExperimentBundle(value) {
	const bundle = assertEnvelopeShape(value);
	const findings = scanSanitizedPayload(bundle);
	if (findings.length > 0) fail$1(findings[0]?.path ?? "$", findings[0]?.reason ?? "redaction scan failed");
	if (canonicalSha256(bundle.payload) !== bundle.payloadDigest) fail$1("$.payloadDigest", "does not match canonical payload");
	if (Date.parse(bundle.observedAt) < Date.parse(bundle.occurredAt)) fail$1("$.observedAt", "must not precede occurredAt");
	const { release, deployment, experiment, executor } = bundle.payload;
	if (!verifyImmutableAgentRelease(release)) fail$1("$.payload.release.releaseDigest", "release digest verification failed");
	if (!verifyAgentDeployment(deployment)) fail$1("$.payload.deployment.deploymentDigest", "deployment digest verification failed");
	if (!verifyExperimentSuite(experiment.suite)) fail$1("$.payload.experiment.suite.suiteDigest", "suite digest verification failed");
	if (!verifyExperimentScorecard(experiment.scorecard)) fail$1("$.payload.experiment.scorecard.scorecardDigest", "scorecard digest verification failed");
	const expectedToolContract = canonicalSha256({
		externalNetwork: false,
		writes: false,
		implementations: release.identity.toolImplementations ?? []
	});
	if (release.identity.toolContractSha256 !== expectedToolContract) fail$1("$.payload.release.identity.toolContractSha256", "does not bind the implementation allowlist");
	if (deployment.releaseId !== release.releaseId || deployment.releaseDigest !== release.releaseDigest || deployment.agentId !== release.agentId) fail$1("$.payload.deployment", "does not reference the bundled release");
	if (deployment.policyVersion !== release.policyVersion) fail$1("$.payload.deployment.policyVersion", "does not match release policyVersion");
	if (![
		"frozen",
		"retired",
		deployment.environment === "dev" ? "draft" : deployment.environment === "eval" ? "trial" : "canary"
	].includes(deployment.status)) fail$1("$.payload.deployment.status", "does not match the non-Production environment");
	const suite = experiment.suite;
	const records = experiment.runRecords;
	const expectedCount = suite.candidates.length * suite.cases.length * suite.seeds.length;
	if (!Number.isSafeInteger(expectedCount) || records.length !== expectedCount) fail$1("$.payload.experiment.runRecords", `must contain exactly candidates x cases x seeds (${expectedCount}) records`);
	const candidates = new Map(suite.candidates.map((candidate) => [candidate.candidateId, candidate]));
	const cases = new Map(suite.cases.map((item) => [item.caseId, item]));
	const seedIndexes = new Map(suite.seeds.map((seed, index) => [seed, index + 1]));
	const combinations = /* @__PURE__ */ new Set();
	for (const [index, record] of records.entries()) {
		const path = `$.payload.experiment.runRecords[${index}]`;
		if (!verifyExperimentRunRecord(record)) fail$1(`${path}.recordDigest`, "record digest verification failed");
		const candidate = candidates.get(record.candidateId);
		const item = cases.get(record.caseId);
		const repeatIndex = seedIndexes.get(record.seed);
		if (candidate === void 0) fail$1(`${path}.candidateId`, "does not reference a suite candidate");
		if (item === void 0) fail$1(`${path}.caseId`, "does not reference a suite case");
		if (repeatIndex === void 0) fail$1(`${path}.seed`, "does not reference a suite seed");
		const combination = `${record.candidateId}\u0000${record.caseId}\u0000${record.seed}`;
		if (combinations.has(combination)) fail$1(path, "duplicates a candidate/case/seed combination");
		combinations.add(combination);
		if (record.runId !== expectedRunId(suite.suiteDigest, record.candidateId, record.caseId, record.seed)) fail$1(`${path}.runId`, "is not derived from the suite combination");
		if (record.experimentId !== suite.experimentId || record.suiteDigest !== suite.suiteDigest) fail$1(path, "does not reference the suite identity");
		if (record.variant !== candidate.variant || record.releaseId !== candidate.releaseId || record.releaseDigest !== candidate.releaseDigest || record.deploymentId !== candidate.deploymentId || record.deploymentDigest !== candidate.deploymentDigest || record.deliveryEnvironment !== candidate.deliveryEnvironment) fail$1(path, "does not match its candidate identity");
		if (candidate.releaseId !== release.releaseId || candidate.releaseDigest !== release.releaseDigest || candidate.deploymentId !== deployment.deploymentId || candidate.deploymentDigest !== deployment.deploymentDigest || candidate.deliveryEnvironment !== deployment.environment) fail$1(`$.payload.experiment.suite.candidates.${candidate.candidateId}`, "does not reference the bundled Release/Deployment");
		if (record.fixtureId !== item.fixtureId || record.fixtureDigest !== item.fixtureDigest || record.dataBoundary !== item.dataBoundary || record.expectedOutputDigest !== item.expectedOutputDigests[record.candidateId]) fail$1(path, "does not match its case fixture contract");
		if (record.repeatIndex !== repeatIndex) fail$1(`${path}.repeatIndex`, "does not match the seed position");
		if (record.truth.basis !== record.dataBoundary || record.truth.simulated !== (record.dataBoundary === "synthetic")) fail$1(`${path}.truth`, "does not match dataBoundary");
		if (record.status === "passed" && (!record.hardGatePassed || record.outputDigest !== record.expectedOutputDigest)) fail$1(`${path}.status`, "passed record must satisfy its expected digest");
		if (record.status === "failed" && record.hardGatePassed) fail$1(`${path}.hardGatePassed`, "failed record cannot pass the hard gate");
		const lifecycle = record.lifecycle;
		if (Date.parse(lifecycle.startedAt) < Date.parse(lifecycle.queuedAt) || Date.parse(lifecycle.finishedAt) < Date.parse(lifecycle.startedAt) || lifecycle.occurredAt !== lifecycle.finishedAt || Date.parse(lifecycle.observedAt) < Date.parse(lifecycle.occurredAt) || Date.parse(lifecycle.observedAt) > Date.parse(bundle.observedAt)) fail$1(`${path}.lifecycle`, "timestamps are inconsistent");
		if (record.timing.endToEndMs + .002 < record.timing.queueWaitMs + record.timing.executionMs) fail$1(`${path}.timing.endToEndMs`, "is shorter than measured components");
	}
	if (combinations.size !== expectedCount) fail$1("$.payload.experiment.runRecords", "does not close every suite combination");
	if (executor.health.completedRunCount !== records.filter((record) => record.lifecycle.state === "completed").length) fail$1("$.payload.executor.health.completedRunCount", "does not match completed RunRecords");
	if (!executor.capabilities.modelInvocation) {
		if (records.some((record) => record.modelInvocations.status !== "available" || record.modelInvocations.value.count !== 0)) fail$1("$.payload.executor.capabilities.modelInvocation", "is false but a RunRecord does not prove zero invocations");
	}
	let expectedScorecard;
	try {
		expectedScorecard = createExperimentScorecard(suite, records, experiment.scorecard.createdAt);
	} catch (error) {
		fail$1("$.payload.experiment", error instanceof Error ? error.message : "scorecard recomputation failed");
	}
	if (!canonicalEqual(experiment.scorecard, expectedScorecard)) fail$1("$.payload.experiment.scorecard", "does not equal the recomputed scorecard");
	if (experiment.scorecard.experimentId !== suite.experimentId || experiment.scorecard.suiteDigest !== suite.suiteDigest || experiment.scorecard.runCount !== records.length) fail$1("$.payload.experiment.scorecard", "does not reference the complete suite");
	const expectedBlockers = experiment.scorecard.gates.filter((gate) => gate.status !== "passed").map((gate) => ({
		id: gate.id,
		status: gate.status,
		reason: gate.reason
	}));
	if (!canonicalEqual(bundle.payload.blockers, expectedBlockers)) fail$1("$.payload.blockers", "must equal every non-passed scorecard gate");
	if (!canonicalEqual(bundle.payload.usageCost, expectedUsageCost(records))) fail$1("$.payload.usageCost", "does not equal RunRecord usage/cost aggregation");
	const evidence = bundle.payload.evidence;
	if (!evidence.some((item) => item.type === "experiment-suite" && item.digest === suite.suiteDigest)) fail$1("$.payload.evidence", "does not bind the suite digest");
	if (!evidence.some((item) => item.type === "scorecard" && item.digest === experiment.scorecard.scorecardDigest)) fail$1("$.payload.evidence", "does not bind the scorecard digest");
	for (const candidate of suite.candidates) if (!evidence.some((item) => item.type === "implementation" && item.digest === candidate.implementationDigest)) fail$1("$.payload.evidence", `does not bind implementation ${candidate.candidateId}`);
}
function verifyNativeExperimentBundle(value) {
	try {
		assertNativeExperimentBundle(value);
		return true;
	} catch {
		return false;
	}
}
function sealNativeTransferManifest(input) {
	const { manifestDigest: _ignored, ...body } = input;
	const cloned = JSON.parse(JSON.stringify(body));
	return {
		...cloned,
		manifestDigest: canonicalSha256(cloned)
	};
}
function assertManifestShape(value) {
	const manifest = objectAt(value, "$", [
		"schemaVersion",
		"createdAt",
		"producer",
		"sourceIdentity",
		"artifacts",
		"exclusions",
		"manifestDigest"
	]);
	literalAt(manifest.schemaVersion, "$.schemaVersion", NATIVE_TRANSFER_MANIFEST_SCHEMA_VERSION);
	isoAt(manifest.createdAt, "$.createdAt");
	const producer = objectAt(manifest.producer, "$.producer", [
		"project",
		"branch",
		"bundleSourceCommit",
		"contractImplementation"
	]);
	stringAt(producer.project, "$.producer.project");
	stringAt(producer.branch, "$.producer.branch");
	if (!/^[a-f0-9]{40,64}$/.test(stringAt(producer.bundleSourceCommit, "$.producer.bundleSourceCommit"))) fail$1("$.producer.bundleSourceCommit", "must be a Git revision");
	const implementation = objectAt(producer.contractImplementation, "$.producer.contractImplementation", ["path", "fileSha256"]);
	relativePathAt(implementation.path, "$.producer.contractImplementation.path");
	digestAt(implementation.fileSha256, "$.producer.contractImplementation.fileSha256");
	const identity = objectAt(manifest.sourceIdentity, "$.sourceIdentity", [
		"releaseId",
		"releaseDigest",
		"sourceSha256",
		"deploymentId",
		"deploymentDigest",
		"experimentId",
		"suiteDigest"
	]);
	idAt(identity.releaseId, "$.sourceIdentity.releaseId");
	digestAt(identity.releaseDigest, "$.sourceIdentity.releaseDigest");
	digestAt(identity.sourceSha256, "$.sourceIdentity.sourceSha256");
	idAt(identity.deploymentId, "$.sourceIdentity.deploymentId");
	digestAt(identity.deploymentDigest, "$.sourceIdentity.deploymentDigest");
	idAt(identity.experimentId, "$.sourceIdentity.experimentId");
	digestAt(identity.suiteDigest, "$.sourceIdentity.suiteDigest");
	const artifacts = objectAt(manifest.artifacts, "$.artifacts", [
		"nativeBundle",
		"schema",
		"legacyCompatibility"
	]);
	const native = objectAt(artifacts.nativeBundle, "$.artifacts.nativeBundle", [
		"path",
		"fileSha256",
		"payloadDigest",
		"envelopeSchemaVersion",
		"bundleSchemaVersion",
		"kind",
		"runCount"
	]);
	relativePathAt(native.path, "$.artifacts.nativeBundle.path");
	digestAt(native.fileSha256, "$.artifacts.nativeBundle.fileSha256");
	digestAt(native.payloadDigest, "$.artifacts.nativeBundle.payloadDigest");
	literalAt(native.envelopeSchemaVersion, "$.artifacts.nativeBundle.envelopeSchemaVersion", "sanitized-envelope/v1");
	literalAt(native.bundleSchemaVersion, "$.artifacts.nativeBundle.bundleSchemaVersion", NATIVE_BUNDLE_SCHEMA_VERSION);
	literalAt(native.kind, "$.artifacts.nativeBundle.kind", NATIVE_BUNDLE_KIND);
	numberAt(native.runCount, "$.artifacts.nativeBundle.runCount", true);
	const schema = objectAt(artifacts.schema, "$.artifacts.schema", [
		"path",
		"fileSha256",
		"schemaId"
	]);
	relativePathAt(schema.path, "$.artifacts.schema.path");
	digestAt(schema.fileSha256, "$.artifacts.schema.fileSha256");
	literalAt(schema.schemaId, "$.artifacts.schema.schemaId", NATIVE_BUNDLE_SCHEMA_ID);
	const legacy = objectAt(artifacts.legacyCompatibility, "$.artifacts.legacyCompatibility", [
		"path",
		"fileSha256",
		"status",
		"importable"
	]);
	relativePathAt(legacy.path, "$.artifacts.legacyCompatibility.path");
	digestAt(legacy.fileSha256, "$.artifacts.legacyCompatibility.fileSha256");
	literalAt(legacy.status, "$.artifacts.legacyCompatibility.status", "incompatible");
	literalAt(legacy.importable, "$.artifacts.legacyCompatibility.importable", false);
	const exclusions = arrayAt(manifest.exclusions, "$.exclusions", REQUIRED_NATIVE_TRANSFER_EXCLUSIONS.length).map((item, index) => stringAt(item, `$.exclusions[${index}]`));
	if (new Set(exclusions).size !== exclusions.length || !canonicalEqual([...exclusions].sort(), [...REQUIRED_NATIVE_TRANSFER_EXCLUSIONS])) fail$1("$.exclusions", "must contain the complete unique redaction boundary");
	digestAt(manifest.manifestDigest, "$.manifestDigest");
	return value;
}
function assertNativeTransferManifest(value, files) {
	const manifest = assertManifestShape(value);
	const { manifestDigest, ...body } = manifest;
	if (canonicalSha256(body) !== manifestDigest) fail$1("$.manifestDigest", "does not match the canonical manifest body");
	const redactionFindings = scanSanitizedPayload(manifest);
	if (redactionFindings.length > 0) fail$1(redactionFindings[0]?.path ?? "$", redactionFindings[0]?.reason ?? "redaction scan failed");
	if (hashBytes$1(files.nativeBundle) !== manifest.artifacts.nativeBundle.fileSha256) fail$1("$.artifacts.nativeBundle.fileSha256", "does not match the transfer file");
	if (hashBytes$1(files.schema) !== manifest.artifacts.schema.fileSha256) fail$1("$.artifacts.schema.fileSha256", "does not match the schema file");
	if (hashBytes$1(files.validatorImplementation) !== manifest.producer.contractImplementation.fileSha256) fail$1("$.producer.contractImplementation.fileSha256", "does not match the validator implementation");
	if (hashBytes$1(files.legacyCompatibility) !== manifest.artifacts.legacyCompatibility.fileSha256) fail$1("$.artifacts.legacyCompatibility.fileSha256", "does not match the legacy report");
	let bundleValue;
	let schemaValue;
	let legacyValue;
	try {
		bundleValue = JSON.parse(files.nativeBundle.toString());
	} catch {
		fail$1("$.artifacts.nativeBundle", "is not valid JSON");
	}
	try {
		schemaValue = JSON.parse(files.schema.toString());
	} catch {
		fail$1("$.artifacts.schema", "is not valid JSON");
	}
	try {
		legacyValue = JSON.parse(files.legacyCompatibility.toString());
	} catch {
		fail$1("$.artifacts.legacyCompatibility", "is not valid JSON");
	}
	assertNativeExperimentBundle(bundleValue);
	const bundle = bundleValue;
	literalAt(objectAt(schemaValue, "$schema", [
		"$schema",
		"$id",
		"title",
		"type",
		"additionalProperties",
		"required",
		"properties",
		"$defs"
	]).$id, "$schema.$id", NATIVE_BUNDLE_SCHEMA_ID);
	const legacy = dynamicObjectAt(legacyValue, "$legacy");
	literalAt(legacy.status, "$legacy.status", "incompatible");
	literalAt(legacy.importable, "$legacy.importable", false);
	if (manifest.artifacts.nativeBundle.payloadDigest !== bundle.payloadDigest || manifest.artifacts.nativeBundle.runCount !== bundle.payload.experiment.runRecords.length) fail$1("$.artifacts.nativeBundle", "does not bind the bundle payload identity and dynamic run count");
	if (manifest.sourceIdentity.releaseId !== bundle.payload.release.releaseId || manifest.sourceIdentity.releaseDigest !== bundle.payload.release.releaseDigest || manifest.sourceIdentity.sourceSha256 !== bundle.payload.release.identity.sourceSha256 || manifest.sourceIdentity.deploymentId !== bundle.payload.deployment.deploymentId || manifest.sourceIdentity.deploymentDigest !== bundle.payload.deployment.deploymentDigest || manifest.sourceIdentity.experimentId !== bundle.payload.experiment.suite.experimentId || manifest.sourceIdentity.suiteDigest !== bundle.payload.experiment.suite.suiteDigest) fail$1("$.sourceIdentity", "does not match the native bundle");
}
function verifyNativeTransferManifest(value, files) {
	try {
		assertNativeTransferManifest(value, files);
		return true;
	} catch {
		return false;
	}
}
//#endregion
//#region src/platform/shadow-campaign.ts
const SHADOW_CAMPAIGN_STATE_SCHEMA_VERSION = "shadow-campaign-state/v1";
const SHADOW_CYCLE_SCHEMA_VERSION = "shadow-observation-cycle/v1";
const SHADOW_SCORECARD_SCHEMA_VERSION = "shadow-partial-scorecard/v1";
const SHADOW_OUTBOX_SCHEMA_VERSION = "shadow-campaign-outbox/v1";
const SHADOW_OUTBOX_MANIFEST_SCHEMA_VERSION = "shadow-campaign-outbox-manifest/v1";
const SHADOW_CHECKPOINT_TRANSACTION_SCHEMA_VERSION = "shadow-checkpoint-transaction/v1";
const MINIMUM_SHADOW_DURATION_MS = 6048e5;
const SHADOW_CAMPAIGN_PROJECT = "dsh-fleet";
const SHADOW_CAMPAIGN_IMPLEMENTATION_PATH = "src/platform/shadow-campaign.ts";
const SHADOW_CAMPAIGN_CHECKPOINT_PATH = "docs/delivery/experiment-shadow-loop-v1/shadow-campaign-checkpoint.json";
const SHADOW_CAMPAIGN_OUTBOX_PATH = "docs/delivery/experiment-shadow-loop-v1/shadow-campaign-outbox.json";
const SHADOW_CAMPAIGN_MANIFEST_PATH = "docs/delivery/experiment-shadow-loop-v1/shadow-campaign-outbox-manifest.json";
const SHADOW_CAMPAIGN_TRANSACTION_PATH = "docs/delivery/experiment-shadow-loop-v1/shadow-campaign-transaction.json";
const SHADOW_OUTBOX_EXCLUSIONS = [
	"absolute-user-paths",
	"business-content",
	"credentials",
	"ingress-endpoint",
	"live-runtime-state",
	"production-promotion",
	"raw-prompts",
	"raw-responses"
];
const DIGEST = /^[a-f0-9]{64}$/;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const LOGICAL_REF = /^(?:fixture|state|repo|api|record|runner):\/\/[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/;
const RELATIVE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[a-zA-Z0-9._/-]+$/;
function clone(value) {
	return JSON.parse(JSON.stringify(value));
}
function fail(message) {
	throw new TypeError(message);
}
function assertId(value, field) {
	if (typeof value !== "string" || !ID.test(value)) fail(`${field} is invalid`);
}
function assertString(value, field) {
	if (typeof value !== "string" || value.length === 0 || value.length > 256) fail(`${field} must be a bounded non-empty string`);
}
function assertBoolean(value, field) {
	if (typeof value !== "boolean") fail(`${field} must be a boolean`);
}
function assertDigest(value, field) {
	if (typeof value !== "string" || !DIGEST.test(value)) fail(`${field} must be a SHA-256 digest`);
}
function assertTime(value, field) {
	if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) || !Number.isFinite(Date.parse(value))) fail(`${field} must be a canonical UTC timestamp`);
}
function assertNonNegativeInteger(value, field) {
	if (!Number.isSafeInteger(value) || value < 0) fail(`${field} must be a non-negative safe integer`);
}
function assertPositiveInteger(value, field) {
	if (!Number.isSafeInteger(value) || value < 1) fail(`${field} must be a positive safe integer`);
}
function assertNonNegativeNumber(value, field) {
	if (typeof value !== "number" || !Number.isFinite(value) || value < 0) fail(`${field} must be a finite non-negative number`);
}
function assertLogicalRef(value, field) {
	if (typeof value !== "string" || !LOGICAL_REF.test(value)) fail(`${field} must be a logical source reference`);
}
function assertDataBoundary(value, field) {
	if (value !== "synthetic" && value !== "frozen-fixture" && value !== "read-only-fixture") fail(`${field} is invalid`);
}
function assertExactKeys(value, field, required, optional = []) {
	if (typeof value !== "object" || value === null || Array.isArray(value)) fail(`${field} must be an object`);
	const keys = Object.keys(value);
	const allowed = /* @__PURE__ */ new Set([...required, ...optional]);
	const unexpected = keys.find((key) => !allowed.has(key));
	if (unexpected !== void 0) fail(`${field} has unknown field ${unexpected}`);
	const missing = required.find((key) => !Object.hasOwn(value, key));
	if (missing !== void 0) fail(`${field} is missing ${missing}`);
}
function assertNonProductionEnvironment(value, field) {
	if (value !== "dev" && value !== "eval" && value !== "shadow") fail(`${field} must be non-Production`);
}
function assertTruth(value, field) {
	assertExactKeys(value, field, [
		"live",
		"recorded",
		"simulated",
		"basis"
	]);
	if (value.live !== false || value.recorded !== true) fail(`${field} cannot claim live or unrecorded truth`);
	if (value.basis !== "synthetic" && value.basis !== "frozen-fixture" && value.basis !== "read-only-fixture") fail(`${field}.basis is invalid`);
	if (typeof value.simulated !== "boolean" || value.simulated !== (value.basis === "synthetic")) fail(`${field}.simulated does not match basis`);
}
function bodyDigest(value, digestKey) {
	const body = clone(value);
	delete body[digestKey];
	return canonicalSha256(body);
}
function hashBytes(value) {
	return createHash("sha256").update(value).digest("hex");
}
function jsonText(value) {
	return `${JSON.stringify(value, null, 2)}\n`;
}
function scheduleFor(suite) {
	return suite.candidates.flatMap((candidate) => suite.cases.flatMap((item) => suite.seeds.map((seed, index) => ({
		candidateId: candidate.candidateId,
		caseId: item.caseId,
		seed,
		repeatIndex: index + 1,
		scheduleKey: canonicalSha256([
			suite.suiteDigest,
			candidate.candidateId,
			item.caseId,
			seed
		]),
		orderKey: canonicalSha256([
			suite.orderSeed,
			candidate.candidateId,
			item.caseId,
			seed
		])
	})))).sort((left, right) => left.orderKey.localeCompare(right.orderKey)).map((item, index) => ({
		ordinal: index + 1,
		candidateId: item.candidateId,
		caseId: item.caseId,
		seed: item.seed,
		repeatIndex: item.repeatIndex,
		scheduleKey: item.scheduleKey
	}));
}
function runContractsFor(suite, schedule) {
	const candidates = new Map(suite.candidates.map((candidate) => [candidate.candidateId, candidate]));
	const cases = new Map(suite.cases.map((item) => [item.caseId, item]));
	return schedule.map((item) => {
		const candidate = candidates.get(item.candidateId);
		const fixture = cases.get(item.caseId);
		const expectedOutputDigest = fixture?.expectedOutputDigests[item.candidateId];
		if (candidate === void 0 || fixture === void 0 || expectedOutputDigest === void 0) fail("suite schedule does not close its run contract");
		return {
			scheduleKey: item.scheduleKey,
			candidateId: candidate.candidateId,
			variant: candidate.variant,
			releaseId: candidate.releaseId,
			releaseDigest: candidate.releaseDigest,
			caseId: fixture.caseId,
			fixtureId: fixture.fixtureId,
			fixtureDigest: fixture.fixtureDigest,
			dataBoundary: fixture.dataBoundary,
			seed: item.seed,
			repeatIndex: item.repeatIndex,
			expectedOutputDigest
		};
	});
}
function sealCampaign(input) {
	const body = clone(input);
	return {
		...body,
		campaignDigest: canonicalSha256(body)
	};
}
function sealDeploymentRevision(input) {
	const body = clone(input);
	return {
		...body,
		revisionDigest: canonicalSha256(body)
	};
}
function sealCycle(input) {
	const body = clone(input);
	return {
		...body,
		cycleDigest: canonicalSha256(body)
	};
}
function aggregateCount(values) {
	if (values.length > 0 && values.every((item) => item.status === "available")) {
		const count = values.reduce((sum, item) => sum + (item.status === "available" ? item.value.count : 0), 0);
		if (!Number.isSafeInteger(count)) return {
			status: "unavailable",
			reasonCode: "aggregate-overflow"
		};
		return {
			status: "available",
			value: { count },
			sourceRef: "record://shadow-observations"
		};
	}
	if (values.length > 0 && values.every((item) => item.status === "not-applicable")) return {
		status: "not-applicable",
		reasonCode: "all-observations-not-applicable"
	};
	return {
		status: "unavailable",
		reasonCode: values.length === 0 ? "no-observations" : "one-or-more-observations-unavailable"
	};
}
function aggregateUsage(values) {
	if (values.length > 0 && values.every((item) => item.status === "not-applicable")) return {
		status: "not-applicable",
		reasonCode: "no-model-invocation"
	};
	if (values.length === 0 || !values.every((item) => item.status === "available")) return {
		status: "unavailable",
		reasonCode: values.length === 0 ? "no-observations" : "one-or-more-observations-unavailable"
	};
	const value = values.reduce((sum, item) => item.status === "available" ? {
		inputTokens: sum.inputTokens + item.value.inputTokens,
		cachedInputTokens: sum.cachedInputTokens + item.value.cachedInputTokens,
		outputTokens: sum.outputTokens + item.value.outputTokens
	} : sum, {
		inputTokens: 0,
		cachedInputTokens: 0,
		outputTokens: 0
	});
	if (![
		value.inputTokens,
		value.cachedInputTokens,
		value.outputTokens
	].every(Number.isSafeInteger)) return {
		status: "unavailable",
		reasonCode: "aggregate-overflow"
	};
	return {
		status: "available",
		value,
		sourceRef: "record://shadow-observations"
	};
}
function aggregateCost(values) {
	if (values.length > 0 && values.every((item) => item.status === "not-applicable")) return {
		status: "not-applicable",
		reasonCode: "no-billable-provider-call"
	};
	if (values.length === 0 || !values.every((item) => item.status === "available")) return {
		status: "unavailable",
		reasonCode: values.length === 0 ? "no-observations" : "one-or-more-observations-unavailable"
	};
	const available = values.flatMap((item) => item.status === "available" ? [item.value] : []);
	if (new Set(available.map((item) => item.currency)).size !== 1 || available.some((item) => !/^(?:0|[1-9][0-9]*)$/.test(item.amountMinor))) return {
		status: "unavailable",
		reasonCode: "cost-units-not-aggregatable"
	};
	return {
		status: "available",
		value: {
			amountMinor: available.reduce((sum, item) => sum + BigInt(item.amountMinor), 0n).toString(),
			currency: available[0]?.currency ?? "UNKNOWN"
		},
		sourceRef: "record://shadow-observations"
	};
}
function createPartialScorecard(campaign, cycles, stateRevision, createdAt) {
	const observations = cycles.flatMap((cycle) => cycle.observations);
	const completedCycleCount = cycles.filter((cycle) => cycle.status === "complete").length;
	const passedRunCount = observations.filter((item) => item.status === "passed").length;
	const scheduleKeys = new Set(observations.map((item) => item.scheduleKey));
	const observedSpanMs = Math.max(0, Date.parse(createdAt) - Date.parse(campaign.createdAt));
	const modelInvocations = aggregateCount(observations.map((item) => item.modelInvocations));
	const usage = aggregateUsage(observations.map((item) => item.usage));
	const cost = aggregateCost(observations.map((item) => item.cost));
	const contracts = new Map(campaign.runContracts.map((contract) => [contract.scheduleKey, contract]));
	const automaticPassed = cycles.length > 0 && cycles.every((cycle) => cycle.status === "complete") && observations.every((item) => {
		const contract = contracts.get(item.scheduleKey);
		return contract !== void 0 && item.status === "passed" && item.hardGatePassed && item.outputDigest === contract.expectedOutputDigest;
	});
	const modelMeasured = observations.length > 0 && observations.every((item) => item.modelInvocations.status === "available");
	const hasModelInvocation = observations.some((item) => item.modelInvocations.status === "available" && item.modelInvocations.value.count > 0);
	const usageCostPassed = modelMeasured && hasModelInvocation && observations.every((item) => {
		if (item.modelInvocations.status !== "available") return false;
		return item.modelInvocations.value.count === 0 ? item.usage.status === "not-applicable" && item.cost.status === "not-applicable" : item.usage.status === "available" && item.cost.status === "available";
	});
	const cycleCoveragePassed = completedCycleCount >= campaign.plannedCycleCount;
	const durationReason = campaign.truth.live ? observedSpanMs >= campaign.minimumDurationMs ? "minimum real Shadow duration observed" : "minimum real Shadow duration not reached" : "offline fixture observation cannot satisfy real Shadow duration";
	const body = {
		schemaVersion: SHADOW_SCORECARD_SCHEMA_VERSION,
		campaignId: campaign.campaignId,
		stateRevision,
		createdAt,
		plannedCycleCount: campaign.plannedCycleCount,
		completedCycleCount,
		partialCycleCount: cycles.length - completedCycleCount,
		expectedRunsPerCycle: campaign.schedule.length,
		observedRunCount: observations.length,
		passedRunCount,
		failedRunCount: observations.length - passedRunCount,
		scheduleCoverageRate: campaign.schedule.length === 0 ? 0 : scheduleKeys.size / campaign.schedule.length,
		observedSpanMs,
		modelInvocations,
		usage,
		cost,
		humanReview: {
			status: "unavailable",
			reasonCode: "independent-review-not-recorded"
		},
		gates: [
			{
				id: "experiment.automatic",
				status: automaticPassed ? "passed" : "hold",
				reason: automaticPassed ? "all recorded observations passed deterministic hard gates" : "one or more deterministic observations are missing or failed"
			},
			{
				id: "campaign.cycle-coverage",
				status: cycleCoveragePassed ? "passed" : "hold",
				reason: cycleCoveragePassed ? "planned complete cycle count reached" : `${completedCycleCount}/${campaign.plannedCycleCount} planned cycles complete`
			},
			{
				id: "shadow.duration-7d",
				status: campaign.truth.live && observedSpanMs >= campaign.minimumDurationMs ? "passed" : "hold",
				reason: durationReason
			},
			{
				id: "usage.cost-observed",
				status: usageCostPassed ? "passed" : "hold",
				reason: usageCostPassed ? "required usage and cost measurements are both available" : `usage/cost prerequisites are incomplete (${usage.status}/${cost.status})`
			},
			{
				id: "review.human-blind",
				status: "hold",
				reason: "independent blind review has not been recorded"
			},
			{
				id: "promotion.production",
				status: "hold",
				reason: "Production promotion remains forbidden while any prerequisite is on hold"
			}
		],
		productionPromotionAllowed: false
	};
	return {
		...body,
		scorecardDigest: canonicalSha256(body)
	};
}
function sealState(input) {
	const body = clone(input);
	return {
		...body,
		stateDigest: canonicalSha256(body)
	};
}
function initialDeployment(bundle, observedAt) {
	const deployment = bundle.payload.deployment;
	if (deployment.environment === "production") fail("native bundle Deployment must be non-Production");
	return sealDeploymentRevision({
		sequence: 1,
		deploymentId: deployment.deploymentId,
		releaseId: deployment.releaseId,
		releaseDigest: deployment.releaseDigest,
		deploymentDigest: deployment.deploymentDigest,
		revision: deployment.revision,
		environment: deployment.environment,
		active: false,
		observedAt,
		previousRevisionDigest: null
	});
}
function createShadowCampaign(bundle, input) {
	assertNativeExperimentBundle(bundle);
	assertId(input.campaignId, "campaignId");
	assertId(input.windowId, "windowId");
	assertTime(input.createdAt, "createdAt");
	if (!Number.isSafeInteger(input.plannedCycleCount) || input.plannedCycleCount < 1) fail("plannedCycleCount must be at least 1");
	const minimumDurationMs = input.minimumDurationMs ?? 6048e5;
	if (!Number.isSafeInteger(minimumDurationMs) || minimumDurationMs < 6048e5) fail("minimumDurationMs must be at least seven days");
	const schedule = scheduleFor(bundle.payload.experiment.suite);
	const runContracts = runContractsFor(bundle.payload.experiment.suite, schedule);
	const campaign = sealCampaign({
		campaignId: input.campaignId,
		windowId: input.windowId,
		createdAt: input.createdAt,
		minimumDurationMs,
		plannedCycleCount: input.plannedCycleCount,
		truth: clone(bundle.payload.truth),
		release: {
			releaseId: bundle.payload.release.releaseId,
			releaseDigest: bundle.payload.release.releaseDigest,
			sourceSha256: bundle.payload.release.identity.sourceSha256
		},
		experimentId: bundle.payload.experiment.suite.experimentId,
		suiteDigest: bundle.payload.experiment.suite.suiteDigest,
		orderSeed: bundle.payload.experiment.suite.orderSeed,
		modelInvocationAllowed: bundle.payload.executor.capabilities.modelInvocation,
		schedule,
		scheduleDigest: canonicalSha256(schedule),
		runContracts,
		runContractsDigest: canonicalSha256(runContracts)
	});
	const deploymentHistory = [initialDeployment(bundle, input.createdAt)];
	const partialScorecard = createPartialScorecard(campaign, [], 0, input.createdAt);
	return sealState({
		schemaVersion: SHADOW_CAMPAIGN_STATE_SCHEMA_VERSION,
		campaign,
		deploymentHistory,
		cycles: [],
		partialScorecard,
		stateRevision: 0,
		previousStateDigest: null,
		updatedAt: input.createdAt
	});
}
function assertMeasurementEnvelope(value, field) {
	assertExactKeys(value, field, ["status"], [
		"value",
		"sourceRef",
		"reasonCode"
	]);
	if (value.status === "available") {
		assertExactKeys(value, field, [
			"status",
			"value",
			"sourceRef"
		]);
		assertLogicalRef(value.sourceRef, `${field}.sourceRef`);
		return "available";
	}
	if (value.status === "unavailable" || value.status === "not-applicable") {
		assertExactKeys(value, field, ["status", "reasonCode"]);
		assertId(value.reasonCode, `${field}.reasonCode`);
		return value.status;
	}
	fail(`${field}.status is invalid`);
}
function assertCountMeasurement(value, field) {
	if (assertMeasurementEnvelope(value, field) !== "available") return;
	const measurement = value;
	assertExactKeys(measurement.value, `${field}.value`, ["count"]);
	assertNonNegativeInteger(measurement.value.count, `${field}.value.count`);
}
function assertToolMeasurement(value, field) {
	if (assertMeasurementEnvelope(value, field) !== "available") return;
	const measurement = value;
	assertExactKeys(measurement.value, `${field}.value`, ["count", "names"]);
	assertNonNegativeInteger(measurement.value.count, `${field}.value.count`);
	if (!Array.isArray(measurement.value.names)) fail(`${field}.value.names must be an array`);
	measurement.value.names.forEach((name, index) => assertId(name, `${field}.value.names[${index}]`));
	if (new Set(measurement.value.names).size !== measurement.value.names.length) fail(`${field}.value.names must be unique`);
	if (measurement.value.names.length > measurement.value.count) fail(`${field}.value.names cannot exceed call count`);
}
function assertUsageMeasurement(value, field) {
	if (assertMeasurementEnvelope(value, field) !== "available") return;
	const measurement = value;
	assertExactKeys(measurement.value, `${field}.value`, [
		"inputTokens",
		"cachedInputTokens",
		"outputTokens"
	]);
	assertNonNegativeInteger(measurement.value.inputTokens, `${field}.value.inputTokens`);
	assertNonNegativeInteger(measurement.value.cachedInputTokens, `${field}.value.cachedInputTokens`);
	assertNonNegativeInteger(measurement.value.outputTokens, `${field}.value.outputTokens`);
	if (measurement.value.cachedInputTokens > measurement.value.inputTokens) fail(`${field}.value.cachedInputTokens cannot exceed inputTokens`);
}
function assertCostMeasurement(value, field) {
	if (assertMeasurementEnvelope(value, field) !== "available") return;
	const measurement = value;
	assertExactKeys(measurement.value, `${field}.value`, ["amountMinor", "currency"]);
	if (typeof measurement.value.amountMinor !== "string" || !/^(?:0|[1-9][0-9]*)$/.test(measurement.value.amountMinor)) fail(`${field}.value.amountMinor must be a non-negative integer string`);
	if (typeof measurement.value.currency !== "string" || !/^[A-Z]{3}$/.test(measurement.value.currency)) fail(`${field}.value.currency must be an ISO-style uppercase currency`);
}
function assertMeasurementCoherence(input, modelInvocationAllowed, field) {
	const { modelInvocations, usage, cost } = input;
	if (!modelInvocationAllowed && (modelInvocations.status !== "available" || modelInvocations.value.count !== 0)) fail(`${field} must prove zero model invocations for this campaign`);
	if (modelInvocations.status === "available") {
		if (modelInvocations.value.count === 0) {
			if (usage.status !== "not-applicable" || cost.status !== "not-applicable") fail(`${field} zero model calls require not-applicable usage and cost`);
		} else {
			if (usage.status === "not-applicable" || cost.status === "not-applicable") fail(`${field} model calls cannot have not-applicable usage or cost`);
			if (cost.status === "available" && usage.status !== "available") fail(`${field} available cost requires available usage`);
		}
	} else if (usage.status === "available" || cost.status === "available") fail(`${field} available usage or cost requires an available model invocation count`);
}
function assertRunRecordForCampaign(state, record, deployment, cycleStartedAt, cycleObservedAt) {
	const field = `RunRecord ${String(record.runId ?? "<unknown>")}`;
	assertExactKeys(record, field, [
		"schemaVersion",
		"runId",
		"experimentId",
		"suiteDigest",
		"candidateId",
		"variant",
		"releaseId",
		"releaseDigest",
		"deploymentId",
		"deploymentDigest",
		"deliveryEnvironment",
		"caseId",
		"fixtureId",
		"fixtureDigest",
		"dataBoundary",
		"seed",
		"repeatIndex",
		"truth",
		"lifecycle",
		"timing",
		"status",
		"hardGatePassed",
		"expectedOutputDigest",
		"modelInvocations",
		"toolCalls",
		"usage",
		"cost",
		"evidence",
		"recordDigest"
	], ["outputDigest", "failure"]);
	if (record.schemaVersion !== "experiment-run-record/v1") fail(`${field}.schemaVersion is unsupported`);
	assertId(record.runId, `${field}.runId`);
	assertId(record.experimentId, `${field}.experimentId`);
	assertDigest(record.suiteDigest, `${field}.suiteDigest`);
	assertId(record.candidateId, `${field}.candidateId`);
	assertString(record.variant, `${field}.variant`);
	assertId(record.releaseId, `${field}.releaseId`);
	assertDigest(record.releaseDigest, `${field}.releaseDigest`);
	assertId(record.deploymentId, `${field}.deploymentId`);
	assertDigest(record.deploymentDigest, `${field}.deploymentDigest`);
	assertNonProductionEnvironment(record.deliveryEnvironment, `${field}.deliveryEnvironment`);
	assertId(record.caseId, `${field}.caseId`);
	assertId(record.fixtureId, `${field}.fixtureId`);
	assertDigest(record.fixtureDigest, `${field}.fixtureDigest`);
	assertDataBoundary(record.dataBoundary, `${field}.dataBoundary`);
	assertNonNegativeInteger(record.seed, `${field}.seed`);
	assertPositiveInteger(record.repeatIndex, `${field}.repeatIndex`);
	assertTruth(record.truth, `${field}.truth`);
	assertExactKeys(record.lifecycle, `${field}.lifecycle`, [
		"state",
		"queuedAt",
		"startedAt",
		"finishedAt",
		"occurredAt",
		"observedAt"
	]);
	if (record.lifecycle.state !== "completed" && record.lifecycle.state !== "failed") fail(`${field}.lifecycle.state is invalid`);
	for (const key of [
		"queuedAt",
		"startedAt",
		"finishedAt",
		"occurredAt",
		"observedAt"
	]) assertTime(record.lifecycle[key], `${field}.lifecycle.${key}`);
	if (Date.parse(record.lifecycle.startedAt) < Date.parse(record.lifecycle.queuedAt) || Date.parse(record.lifecycle.finishedAt) < Date.parse(record.lifecycle.startedAt) || record.lifecycle.occurredAt !== record.lifecycle.finishedAt || Date.parse(record.lifecycle.observedAt) < Date.parse(record.lifecycle.occurredAt)) fail(`${field}.lifecycle timestamps are inconsistent`);
	if (Date.parse(record.lifecycle.occurredAt) < Date.parse(cycleStartedAt) || Date.parse(record.lifecycle.observedAt) > Date.parse(cycleObservedAt)) fail(`${field}.lifecycle falls outside the cycle window`);
	assertExactKeys(record.timing, `${field}.timing`, [
		"queueWaitMs",
		"executionMs",
		"endToEndMs"
	]);
	assertNonNegativeNumber(record.timing.queueWaitMs, `${field}.timing.queueWaitMs`);
	assertNonNegativeNumber(record.timing.executionMs, `${field}.timing.executionMs`);
	assertNonNegativeNumber(record.timing.endToEndMs, `${field}.timing.endToEndMs`);
	if (record.timing.endToEndMs + .002 < record.timing.queueWaitMs + record.timing.executionMs) fail(`${field}.timing.endToEndMs is shorter than its components`);
	if (record.status !== "passed" && record.status !== "failed") fail(`${field}.status is invalid`);
	assertBoolean(record.hardGatePassed, `${field}.hardGatePassed`);
	assertDigest(record.expectedOutputDigest, `${field}.expectedOutputDigest`);
	if (record.outputDigest !== void 0) assertDigest(record.outputDigest, `${field}.outputDigest`);
	assertCountMeasurement(record.modelInvocations, `${field}.modelInvocations`);
	assertToolMeasurement(record.toolCalls, `${field}.toolCalls`);
	assertUsageMeasurement(record.usage, `${field}.usage`);
	assertCostMeasurement(record.cost, `${field}.cost`);
	assertMeasurementCoherence(record, state.campaign.modelInvocationAllowed, `${field}.measurements`);
	if (!Array.isArray(record.evidence)) fail(`${field}.evidence must be an array`);
	record.evidence.forEach((evidence, index) => {
		const evidenceField = `${field}.evidence[${index}]`;
		assertExactKeys(evidence, evidenceField, [
			"type",
			"digest",
			"occurredAt",
			"sourceRef"
		]);
		assertId(evidence.type, `${evidenceField}.type`);
		assertDigest(evidence.digest, `${evidenceField}.digest`);
		assertTime(evidence.occurredAt, `${evidenceField}.occurredAt`);
		assertLogicalRef(evidence.sourceRef, `${evidenceField}.sourceRef`);
	});
	if (record.failure !== void 0) {
		assertExactKeys(record.failure, `${field}.failure`, ["code", "messageDigest"]);
		assertId(record.failure.code, `${field}.failure.code`);
		assertDigest(record.failure.messageDigest, `${field}.failure.messageDigest`);
	}
	if (!verifyExperimentRunRecord(record)) fail(`${field} digest verification failed`);
	const item = state.campaign.schedule.find((entry) => entry.candidateId === record.candidateId && entry.caseId === record.caseId && entry.seed === record.seed);
	const contract = item === void 0 ? void 0 : state.campaign.runContracts.find((entry) => entry.scheduleKey === item.scheduleKey);
	if (item === void 0 || contract === void 0 || item.repeatIndex !== record.repeatIndex) fail(`${field} is outside the deterministic schedule`);
	if (record.experimentId !== state.campaign.experimentId || record.suiteDigest !== state.campaign.suiteDigest) fail(`${field} does not reference the campaign suite`);
	if (record.releaseId !== state.campaign.release.releaseId || record.releaseDigest !== state.campaign.release.releaseDigest) fail(`${field} does not reference the frozen Release`);
	if (record.deploymentId !== deployment.deploymentId || record.deploymentDigest !== deployment.deploymentDigest || record.deliveryEnvironment !== deployment.environment) fail(`${field} does not reference the cycle Deployment revision`);
	if (record.candidateId !== contract.candidateId || record.variant !== contract.variant || record.releaseId !== contract.releaseId || record.releaseDigest !== contract.releaseDigest || record.caseId !== contract.caseId || record.fixtureId !== contract.fixtureId || record.fixtureDigest !== contract.fixtureDigest || record.dataBoundary !== contract.dataBoundary || record.seed !== contract.seed || record.repeatIndex !== contract.repeatIndex || record.expectedOutputDigest !== contract.expectedOutputDigest) fail(`${field} does not match the frozen suite/case contract`);
	if (record.truth.basis !== contract.dataBoundary || record.truth.simulated !== (contract.dataBoundary === "synthetic") || canonicalSha256(record.truth) !== canonicalSha256(state.campaign.truth)) fail(`${field}.truth does not match the frozen campaign`);
	if (record.status === "passed" && (!record.hardGatePassed || record.outputDigest !== contract.expectedOutputDigest || record.lifecycle.state !== "completed" || record.failure !== void 0)) fail(`${field} passed status is not proven by the hard gate`);
	if (record.status === "failed" && record.hardGatePassed) fail(`${field} failed status cannot pass the hard gate`);
	if (record.lifecycle.state === "failed" && (record.status !== "failed" || record.failure === void 0)) fail(`${field} failed lifecycle requires a failure record`);
	return item;
}
function observationFor(state, cycleId, record, deployment, cycleStartedAt, cycleObservedAt) {
	const item = assertRunRecordForCampaign(state, record, deployment, cycleStartedAt, cycleObservedAt);
	return {
		observationId: `observation-${canonicalSha256([
			state.campaign.campaignId,
			cycleId,
			item.scheduleKey,
			record.recordDigest
		]).slice(0, 40)}`,
		sourceRunId: record.runId,
		recordDigest: record.recordDigest,
		scheduleKey: item.scheduleKey,
		candidateId: record.candidateId,
		caseId: record.caseId,
		seed: record.seed,
		repeatIndex: record.repeatIndex,
		deliveryEnvironment: record.deliveryEnvironment,
		status: record.status,
		hardGatePassed: record.hardGatePassed,
		...record.outputDigest === void 0 ? {} : { outputDigest: record.outputDigest },
		modelInvocations: clone(record.modelInvocations),
		toolCalls: clone(record.toolCalls),
		usage: clone(record.usage),
		cost: clone(record.cost),
		occurredAt: record.lifecycle.occurredAt,
		observedAt: record.lifecycle.observedAt,
		evidenceDigest: canonicalSha256(record.evidence),
		truth: clone(record.truth)
	};
}
function appendShadowCycle(state, input) {
	assertShadowCampaignState(state);
	assertId(input.cycleId, "cycleId");
	assertNonNegativeInteger(input.sequence, "sequence");
	if (input.sequence < 1) fail("sequence must be at least 1");
	assertTime(input.startedAt, "startedAt");
	assertTime(input.observedAt, "observedAt");
	if (Date.parse(input.startedAt) > Date.parse(input.observedAt)) fail("cycle observedAt precedes startedAt");
	if (!Array.isArray(input.runRecords) || input.runRecords.length === 0 || input.runRecords.length > state.campaign.schedule.length) fail("cycle runRecords cardinality is invalid");
	const existing = state.cycles.find((cycle) => cycle.cycleId === input.cycleId || cycle.sequence === input.sequence);
	if (existing === void 0) {
		const previousSourceRunIds = new Set(state.cycles.flatMap((cycle) => cycle.observations.map((observation) => observation.sourceRunId)));
		const previousRecordDigests = new Set(state.cycles.flatMap((cycle) => cycle.observations.map((observation) => observation.recordDigest)));
		if (input.runRecords.some((record) => typeof record?.runId === "string" && previousSourceRunIds.has(record.runId))) fail("cycle contains a duplicate source RunRecord from an earlier cycle");
		if (input.runRecords.some((record) => typeof record?.recordDigest === "string" && previousRecordDigests.has(record.recordDigest))) fail("cycle contains a duplicate record digest from an earlier cycle");
	}
	const deployment = existing === void 0 ? state.deploymentHistory.at(-1) : state.deploymentHistory.find((revision) => revision.revisionDigest === existing.deploymentRevisionDigest);
	if (deployment === void 0) fail("campaign has no Deployment revision for the cycle");
	const observations = input.runRecords.map((record) => observationFor(state, input.cycleId, record, deployment, input.startedAt, input.observedAt)).sort((left, right) => {
		return (state.campaign.schedule.find((item) => item.scheduleKey === left.scheduleKey)?.ordinal ?? 0) - (state.campaign.schedule.find((item) => item.scheduleKey === right.scheduleKey)?.ordinal ?? 0);
	});
	const combinationKeys = observations.map((item) => item.scheduleKey);
	if (new Set(combinationKeys).size !== combinationKeys.length) fail("cycle contains duplicate candidate/case/seed observations");
	const proposed = sealCycle({
		schemaVersion: SHADOW_CYCLE_SCHEMA_VERSION,
		cycleId: input.cycleId,
		sequence: input.sequence,
		windowId: state.campaign.windowId,
		startedAt: input.startedAt,
		observedAt: input.observedAt,
		deploymentRevisionDigest: deployment.revisionDigest,
		expectedRunCount: state.campaign.schedule.length,
		status: observations.length === state.campaign.schedule.length ? "complete" : "partial",
		observations,
		previousCycleDigest: existing === void 0 ? state.cycles.at(-1)?.cycleDigest ?? null : existing.previousCycleDigest
	});
	if (existing !== void 0) {
		if (existing.status === "complete" && existing.cycleDigest === proposed.cycleDigest) return state;
		fail("cycle replay conflicts with an append-only cycle");
	}
	if (input.sequence !== state.cycles.length + 1) fail("cycle sequence is out of order");
	const previousCycle = state.cycles.at(-1);
	if (previousCycle !== void 0 && Date.parse(input.startedAt) < Date.parse(previousCycle.observedAt)) fail("cycle startedAt overlaps an earlier cycle");
	if (Date.parse(input.observedAt) < Date.parse(state.updatedAt)) fail("cycle observedAt is older than the campaign checkpoint");
	const cycles = [...clone(state.cycles), proposed];
	const stateRevision = state.stateRevision + 1;
	return sealState({
		schemaVersion: SHADOW_CAMPAIGN_STATE_SCHEMA_VERSION,
		campaign: clone(state.campaign),
		deploymentHistory: clone(state.deploymentHistory),
		cycles,
		partialScorecard: createPartialScorecard(state.campaign, cycles, stateRevision, input.observedAt),
		stateRevision,
		previousStateDigest: state.stateDigest,
		updatedAt: input.observedAt
	});
}
function appendShadowDeploymentRevision(state, deployment, observedAt) {
	assertShadowCampaignState(state);
	if (!verifyAgentDeployment(deployment)) fail("Deployment digest verification failed");
	assertTime(observedAt, "observedAt");
	if (deployment.environment === "production" || deployment.active) fail("Shadow campaign rejects active or Production Deployment revisions");
	const previous = state.deploymentHistory.at(-1);
	if (previous === void 0) fail("campaign has no Deployment revision");
	if (deployment.deploymentDigest === previous.deploymentDigest) {
		if (deployment.deploymentId === previous.deploymentId && deployment.releaseId === previous.releaseId && deployment.releaseDigest === previous.releaseDigest && deployment.revision === previous.revision && deployment.environment === previous.environment && observedAt === previous.observedAt) return state;
		fail("Deployment replay conflicts with the recorded revision");
	}
	if (deployment.deploymentId !== previous.deploymentId || deployment.releaseId !== state.campaign.release.releaseId || deployment.releaseDigest !== state.campaign.release.releaseDigest) fail("Deployment revision does not preserve frozen Release identity");
	if (deployment.revision !== previous.revision + 1) fail("Deployment revision is out of order");
	if (Date.parse(observedAt) < Date.parse(state.updatedAt)) fail("Deployment revision observedAt is older than the checkpoint");
	if (Date.parse(observedAt) < Date.parse(deployment.updatedAt)) fail("Deployment revision observedAt predates its source update");
	const next = sealDeploymentRevision({
		sequence: previous.sequence + 1,
		deploymentId: deployment.deploymentId,
		releaseId: deployment.releaseId,
		releaseDigest: deployment.releaseDigest,
		deploymentDigest: deployment.deploymentDigest,
		revision: deployment.revision,
		environment: deployment.environment,
		active: false,
		observedAt,
		previousRevisionDigest: previous.revisionDigest
	});
	const stateRevision = state.stateRevision + 1;
	return sealState({
		schemaVersion: SHADOW_CAMPAIGN_STATE_SCHEMA_VERSION,
		campaign: clone(state.campaign),
		deploymentHistory: [...clone(state.deploymentHistory), next],
		cycles: clone(state.cycles),
		partialScorecard: createPartialScorecard(state.campaign, state.cycles, stateRevision, observedAt),
		stateRevision,
		previousStateDigest: state.stateDigest,
		updatedAt: observedAt
	});
}
function assertSchedule(schedule, campaign) {
	if (!Array.isArray(schedule) || schedule.length === 0) fail("campaign schedule must be non-empty");
	schedule.forEach((item, index) => {
		assertExactKeys(item, `schedule[${index}]`, [
			"ordinal",
			"candidateId",
			"caseId",
			"seed",
			"repeatIndex",
			"scheduleKey"
		]);
		if (item.ordinal !== index + 1) fail("campaign schedule ordinal is not contiguous");
		assertId(item.candidateId, "schedule.candidateId");
		assertId(item.caseId, "schedule.caseId");
		assertNonNegativeInteger(item.seed, "schedule.seed");
		if (!Number.isSafeInteger(item.repeatIndex) || item.repeatIndex < 1) fail("schedule.repeatIndex is invalid");
		assertDigest(item.scheduleKey, "schedule.scheduleKey");
		const expected = canonicalSha256([
			campaign.suiteDigest,
			item.candidateId,
			item.caseId,
			item.seed
		]);
		if (item.scheduleKey !== expected) fail("scheduleKey is not deterministic");
	});
	if (new Set(schedule.map((item) => item.scheduleKey)).size !== schedule.length) fail("campaign schedule contains duplicates");
}
function assertRunContracts(contracts, campaign) {
	if (!Array.isArray(contracts) || contracts.length !== campaign.schedule.length) fail("campaign runContracts must close the schedule");
	contracts.forEach((contract, index) => {
		const field = `runContracts[${index}]`;
		assertExactKeys(contract, field, [
			"scheduleKey",
			"candidateId",
			"variant",
			"releaseId",
			"releaseDigest",
			"caseId",
			"fixtureId",
			"fixtureDigest",
			"dataBoundary",
			"seed",
			"repeatIndex",
			"expectedOutputDigest"
		]);
		assertDigest(contract.scheduleKey, `${field}.scheduleKey`);
		assertId(contract.candidateId, `${field}.candidateId`);
		assertString(contract.variant, `${field}.variant`);
		assertId(contract.releaseId, `${field}.releaseId`);
		assertDigest(contract.releaseDigest, `${field}.releaseDigest`);
		assertId(contract.caseId, `${field}.caseId`);
		assertId(contract.fixtureId, `${field}.fixtureId`);
		assertDigest(contract.fixtureDigest, `${field}.fixtureDigest`);
		assertDataBoundary(contract.dataBoundary, `${field}.dataBoundary`);
		assertNonNegativeInteger(contract.seed, `${field}.seed`);
		assertPositiveInteger(contract.repeatIndex, `${field}.repeatIndex`);
		assertDigest(contract.expectedOutputDigest, `${field}.expectedOutputDigest`);
		const schedule = campaign.schedule[index];
		if (schedule === void 0 || contract.scheduleKey !== schedule.scheduleKey || contract.candidateId !== schedule.candidateId || contract.caseId !== schedule.caseId || contract.seed !== schedule.seed || contract.repeatIndex !== schedule.repeatIndex) fail(`${field} does not bind its schedule item`);
		if (contract.releaseId !== campaign.release.releaseId || contract.releaseDigest !== campaign.release.releaseDigest) fail(`${field} does not bind the frozen Release`);
	});
	if (new Set(contracts.map((contract) => contract.scheduleKey)).size !== contracts.length) fail("campaign runContracts contain duplicates");
}
function assertPartialScorecardShape(value) {
	const field = "partialScorecard";
	assertExactKeys(value, field, [
		"schemaVersion",
		"campaignId",
		"stateRevision",
		"createdAt",
		"plannedCycleCount",
		"completedCycleCount",
		"partialCycleCount",
		"expectedRunsPerCycle",
		"observedRunCount",
		"passedRunCount",
		"failedRunCount",
		"scheduleCoverageRate",
		"observedSpanMs",
		"modelInvocations",
		"usage",
		"cost",
		"humanReview",
		"gates",
		"productionPromotionAllowed",
		"scorecardDigest"
	]);
	if (value.schemaVersion !== "shadow-partial-scorecard/v1") fail(`${field}.schemaVersion is invalid`);
	assertId(value.campaignId, `${field}.campaignId`);
	for (const key of [
		"stateRevision",
		"plannedCycleCount",
		"completedCycleCount",
		"partialCycleCount",
		"expectedRunsPerCycle",
		"observedRunCount",
		"passedRunCount",
		"failedRunCount",
		"observedSpanMs"
	]) assertNonNegativeInteger(value[key], `${field}.${key}`);
	assertTime(value.createdAt, `${field}.createdAt`);
	if (typeof value.scheduleCoverageRate !== "number" || !Number.isFinite(value.scheduleCoverageRate) || value.scheduleCoverageRate < 0 || value.scheduleCoverageRate > 1) fail(`${field}.scheduleCoverageRate is invalid`);
	assertCountMeasurement(value.modelInvocations, `${field}.modelInvocations`);
	assertUsageMeasurement(value.usage, `${field}.usage`);
	assertCostMeasurement(value.cost, `${field}.cost`);
	assertExactKeys(value.humanReview, `${field}.humanReview`, ["status", "reasonCode"]);
	if (value.humanReview.status !== "unavailable" || value.humanReview.reasonCode !== "independent-review-not-recorded") fail(`${field}.humanReview is invalid`);
	if (!Array.isArray(value.gates) || value.gates.length === 0) fail(`${field}.gates must be non-empty`);
	value.gates.forEach((gate, index) => {
		assertExactKeys(gate, `${field}.gates[${index}]`, [
			"id",
			"status",
			"reason"
		]);
		assertId(gate.id, `${field}.gates[${index}].id`);
		if (gate.status !== "passed" && gate.status !== "hold") fail(`${field}.gates[${index}].status is invalid`);
		assertString(gate.reason, `${field}.gates[${index}].reason`);
	});
	if (new Set(value.gates.map((gate) => gate.id)).size !== value.gates.length) fail(`${field}.gates contain duplicate ids`);
	if (value.productionPromotionAllowed !== false) fail(`${field} cannot allow Production promotion`);
	assertDigest(value.scorecardDigest, `${field}.scorecardDigest`);
	if (bodyDigest(value, "scorecardDigest") !== value.scorecardDigest) fail(`${field}.scorecardDigest verification failed`);
}
function assertShadowCampaignState(value) {
	assertExactKeys(value, "state", [
		"schemaVersion",
		"campaign",
		"deploymentHistory",
		"cycles",
		"partialScorecard",
		"stateRevision",
		"previousStateDigest",
		"updatedAt",
		"stateDigest"
	]);
	if (value.schemaVersion !== "shadow-campaign-state/v1") fail("state schemaVersion is unsupported");
	assertDigest(value.stateDigest, "state.stateDigest");
	if (bodyDigest(value, "stateDigest") !== value.stateDigest) fail("state digest verification failed");
	const findings = scanSanitizedPayload(value);
	if (findings.length > 0) fail(`state redaction rejected at ${findings[0]?.path ?? "$"}`);
	const state = value;
	assertExactKeys(state.campaign, "campaign", [
		"campaignId",
		"windowId",
		"createdAt",
		"minimumDurationMs",
		"plannedCycleCount",
		"truth",
		"release",
		"experimentId",
		"suiteDigest",
		"orderSeed",
		"modelInvocationAllowed",
		"schedule",
		"scheduleDigest",
		"runContracts",
		"runContractsDigest",
		"campaignDigest"
	]);
	assertId(state.campaign.campaignId, "campaign.campaignId");
	assertId(state.campaign.windowId, "campaign.windowId");
	assertTime(state.campaign.createdAt, "campaign.createdAt");
	assertNonNegativeInteger(state.campaign.minimumDurationMs, "campaign.minimumDurationMs");
	if (state.campaign.minimumDurationMs < 6048e5) fail("campaign minimum duration is below seven days");
	if (!Number.isSafeInteger(state.campaign.plannedCycleCount) || state.campaign.plannedCycleCount < 1) fail("campaign plannedCycleCount is invalid");
	assertTruth(state.campaign.truth, "campaign.truth");
	assertExactKeys(state.campaign.release, "campaign.release", [
		"releaseId",
		"releaseDigest",
		"sourceSha256"
	]);
	assertId(state.campaign.release.releaseId, "campaign.release.releaseId");
	assertDigest(state.campaign.release.releaseDigest, "campaign.release.releaseDigest");
	assertDigest(state.campaign.release.sourceSha256, "campaign.release.sourceSha256");
	assertId(state.campaign.experimentId, "campaign.experimentId");
	assertDigest(state.campaign.suiteDigest, "campaign.suiteDigest");
	assertNonNegativeInteger(state.campaign.orderSeed, "campaign.orderSeed");
	assertBoolean(state.campaign.modelInvocationAllowed, "campaign.modelInvocationAllowed");
	assertSchedule(state.campaign.schedule, state.campaign);
	assertDigest(state.campaign.scheduleDigest, "campaign.scheduleDigest");
	if (canonicalSha256(state.campaign.schedule) !== state.campaign.scheduleDigest) fail("campaign schedule digest verification failed");
	assertRunContracts(state.campaign.runContracts, state.campaign);
	assertDigest(state.campaign.runContractsDigest, "campaign.runContractsDigest");
	if (canonicalSha256(state.campaign.runContracts) !== state.campaign.runContractsDigest) fail("campaign runContracts digest verification failed");
	assertDigest(state.campaign.campaignDigest, "campaign.campaignDigest");
	if (bodyDigest(state.campaign, "campaignDigest") !== state.campaign.campaignDigest) fail("campaign digest verification failed");
	if (!Array.isArray(state.deploymentHistory) || state.deploymentHistory.length === 0) fail("deploymentHistory must be non-empty");
	const deploymentDigests = /* @__PURE__ */ new Set();
	state.deploymentHistory.forEach((revision, index) => {
		const field = `deploymentHistory[${index}]`;
		assertExactKeys(revision, field, [
			"sequence",
			"deploymentId",
			"releaseId",
			"releaseDigest",
			"deploymentDigest",
			"revision",
			"environment",
			"active",
			"observedAt",
			"previousRevisionDigest",
			"revisionDigest"
		]);
		if (revision.sequence !== index + 1) fail("Deployment history sequence is not contiguous");
		assertId(revision.deploymentId, `${field}.deploymentId`);
		assertId(revision.releaseId, `${field}.releaseId`);
		assertDigest(revision.releaseDigest, `${field}.releaseDigest`);
		assertDigest(revision.deploymentDigest, `${field}.deploymentDigest`);
		assertNonNegativeInteger(revision.revision, `${field}.revision`);
		assertNonProductionEnvironment(revision.environment, `${field}.environment`);
		if (revision.active !== false) fail("Shadow campaign cannot contain an active Deployment");
		assertTime(revision.observedAt, `${field}.observedAt`);
		assertDigest(revision.revisionDigest, `${field}.revisionDigest`);
		if (revision.releaseId !== state.campaign.release.releaseId || revision.releaseDigest !== state.campaign.release.releaseDigest) fail("Deployment history does not bind the frozen Release");
		if (revision.previousRevisionDigest !== (index === 0 ? null : state.deploymentHistory[index - 1]?.revisionDigest)) fail("Deployment history digest chain is broken");
		if (revision.previousRevisionDigest !== null) assertDigest(revision.previousRevisionDigest, `${field}.previousRevisionDigest`);
		const previous = state.deploymentHistory[index - 1];
		if (previous !== void 0 && (revision.deploymentId !== previous.deploymentId || revision.revision !== previous.revision + 1 || Date.parse(revision.observedAt) < Date.parse(previous.observedAt))) fail("Deployment history ID, revision, or time continuity is broken");
		if (Date.parse(revision.observedAt) < Date.parse(state.campaign.createdAt)) fail("Deployment revision predates the campaign");
		if (deploymentDigests.has(revision.deploymentDigest)) fail("Deployment history reuses a deployment digest");
		deploymentDigests.add(revision.deploymentDigest);
		if (bodyDigest(revision, "revisionDigest") !== revision.revisionDigest) fail("Deployment revision digest verification failed");
	});
	if (!Array.isArray(state.cycles)) fail("cycles must be an array");
	const sourceRunIds = /* @__PURE__ */ new Set();
	const recordDigests = /* @__PURE__ */ new Set();
	const cycleIds = /* @__PURE__ */ new Set();
	state.cycles.forEach((cycle, index) => {
		const cycleField = `cycles[${index}]`;
		assertExactKeys(cycle, cycleField, [
			"schemaVersion",
			"cycleId",
			"sequence",
			"windowId",
			"startedAt",
			"observedAt",
			"deploymentRevisionDigest",
			"expectedRunCount",
			"status",
			"observations",
			"previousCycleDigest",
			"cycleDigest"
		]);
		if (cycle.schemaVersion !== "shadow-observation-cycle/v1" || cycle.sequence !== index + 1 || cycle.windowId !== state.campaign.windowId) fail("cycle identity is invalid");
		assertId(cycle.cycleId, `${cycleField}.cycleId`);
		if (cycleIds.has(cycle.cycleId)) fail("cycleId is duplicated");
		cycleIds.add(cycle.cycleId);
		assertTime(cycle.startedAt, `${cycleField}.startedAt`);
		assertTime(cycle.observedAt, `${cycleField}.observedAt`);
		if (Date.parse(cycle.startedAt) > Date.parse(cycle.observedAt)) fail("cycle observedAt precedes startedAt");
		const previousCycle = state.cycles[index - 1];
		if (previousCycle !== void 0 && Date.parse(cycle.startedAt) < Date.parse(previousCycle.observedAt)) fail("cycle time sequence overlaps");
		if (cycle.previousCycleDigest !== (index === 0 ? null : state.cycles[index - 1]?.cycleDigest)) fail("cycle digest chain is broken");
		if (cycle.previousCycleDigest !== null) assertDigest(cycle.previousCycleDigest, `${cycleField}.previousCycleDigest`);
		assertDigest(cycle.deploymentRevisionDigest, `${cycleField}.deploymentRevisionDigest`);
		const deployment = state.deploymentHistory.find((revision) => revision.revisionDigest === cycle.deploymentRevisionDigest);
		if (deployment === void 0) fail("cycle Deployment reference is not closed");
		if (Date.parse(deployment.observedAt) > Date.parse(cycle.startedAt)) fail("cycle predates its Deployment revision");
		if (cycle.expectedRunCount !== state.campaign.schedule.length) fail("cycle expectedRunCount drifted");
		assertPositiveInteger(cycle.expectedRunCount, `${cycleField}.expectedRunCount`);
		if (cycle.status !== "partial" && cycle.status !== "complete") fail(`${cycleField}.status is invalid`);
		if (!Array.isArray(cycle.observations) || cycle.observations.length === 0 || cycle.observations.length > cycle.expectedRunCount) fail("cycle observations cardinality is invalid");
		const keys = /* @__PURE__ */ new Set();
		let previousOrdinal = 0;
		cycle.observations.forEach((observation, observationIndex) => {
			const field = `${cycleField}.observations[${observationIndex}]`;
			assertExactKeys(observation, field, [
				"observationId",
				"sourceRunId",
				"recordDigest",
				"scheduleKey",
				"candidateId",
				"caseId",
				"seed",
				"repeatIndex",
				"deliveryEnvironment",
				"status",
				"hardGatePassed",
				"modelInvocations",
				"toolCalls",
				"usage",
				"cost",
				"occurredAt",
				"observedAt",
				"evidenceDigest",
				"truth"
			], ["outputDigest"]);
			assertId(observation.observationId, `${field}.observationId`);
			assertId(observation.sourceRunId, `${field}.sourceRunId`);
			assertDigest(observation.recordDigest, `${field}.recordDigest`);
			assertDigest(observation.scheduleKey, `${field}.scheduleKey`);
			assertId(observation.candidateId, `${field}.candidateId`);
			assertId(observation.caseId, `${field}.caseId`);
			assertNonNegativeInteger(observation.seed, `${field}.seed`);
			assertPositiveInteger(observation.repeatIndex, `${field}.repeatIndex`);
			if (keys.has(observation.scheduleKey)) fail("cycle contains duplicate schedule observations");
			keys.add(observation.scheduleKey);
			const item = state.campaign.schedule.find((entry) => entry.scheduleKey === observation.scheduleKey);
			if (item === void 0 || item.candidateId !== observation.candidateId || item.caseId !== observation.caseId || item.seed !== observation.seed || item.repeatIndex !== observation.repeatIndex) fail("observation schedule reference is invalid");
			if (item.ordinal <= previousOrdinal) fail("cycle observations are not in deterministic schedule order");
			previousOrdinal = item.ordinal;
			const contract = state.campaign.runContracts.find((entry) => entry.scheduleKey === item.scheduleKey);
			if (contract === void 0) fail("observation run contract is not closed");
			const expectedId = `observation-${canonicalSha256([
				state.campaign.campaignId,
				cycle.cycleId,
				item.scheduleKey,
				observation.recordDigest
			]).slice(0, 40)}`;
			if (observation.observationId !== expectedId) fail("observation id is not deterministic");
			assertNonProductionEnvironment(observation.deliveryEnvironment, `${field}.deliveryEnvironment`);
			if (observation.deliveryEnvironment !== deployment.environment) fail("observation environment does not match its Deployment revision");
			if (observation.status !== "passed" && observation.status !== "failed") fail(`${field}.status is invalid`);
			assertBoolean(observation.hardGatePassed, `${field}.hardGatePassed`);
			if (observation.outputDigest !== void 0) assertDigest(observation.outputDigest, `${field}.outputDigest`);
			if (observation.status === "passed" && (!observation.hardGatePassed || observation.outputDigest !== contract.expectedOutputDigest)) fail("passed observation does not prove its hard gate");
			if (observation.status === "failed" && observation.hardGatePassed) fail("failed observation cannot pass its hard gate");
			assertTruth(observation.truth, `${field}.truth`);
			if (canonicalSha256(observation.truth) !== canonicalSha256(state.campaign.truth)) fail("observation truth does not match the campaign");
			assertCountMeasurement(observation.modelInvocations, `${field}.modelInvocations`);
			assertToolMeasurement(observation.toolCalls, `${field}.toolCalls`);
			assertUsageMeasurement(observation.usage, `${field}.usage`);
			assertCostMeasurement(observation.cost, `${field}.cost`);
			assertMeasurementCoherence(observation, state.campaign.modelInvocationAllowed, `${field}.measurements`);
			assertTime(observation.occurredAt, `${field}.occurredAt`);
			assertTime(observation.observedAt, `${field}.observedAt`);
			if (Date.parse(observation.occurredAt) < Date.parse(cycle.startedAt) || Date.parse(observation.observedAt) < Date.parse(observation.occurredAt) || Date.parse(observation.observedAt) > Date.parse(cycle.observedAt)) fail("observation timestamps are outside the cycle");
			assertDigest(observation.evidenceDigest, `${field}.evidenceDigest`);
			if (sourceRunIds.has(observation.sourceRunId)) fail("campaign reuses a source RunRecord across cycles");
			if (recordDigests.has(observation.recordDigest)) fail("campaign reuses a record digest across cycles");
			sourceRunIds.add(observation.sourceRunId);
			recordDigests.add(observation.recordDigest);
		});
		if (cycle.status !== (cycle.observations.length === cycle.expectedRunCount ? "complete" : "partial")) fail("cycle status does not match observation cardinality");
		assertDigest(cycle.cycleDigest, `${cycleField}.cycleDigest`);
		if (bodyDigest(cycle, "cycleDigest") !== cycle.cycleDigest) fail("cycle digest verification failed");
	});
	assertNonNegativeInteger(state.stateRevision, "state.stateRevision");
	if (state.stateRevision !== state.cycles.length + state.deploymentHistory.length - 1) fail("stateRevision does not match append-only history");
	if (state.stateRevision === 0 && state.previousStateDigest !== null) fail("initial state cannot have previousStateDigest");
	if (state.stateRevision > 0 && state.previousStateDigest === null) fail("revised state must have previousStateDigest");
	if (state.previousStateDigest !== null) assertDigest(state.previousStateDigest, "state.previousStateDigest");
	assertTime(state.updatedAt, "state.updatedAt");
	if ([
		state.campaign.createdAt,
		...state.deploymentHistory.map((item) => item.observedAt),
		...state.cycles.map((item) => item.observedAt)
	].sort((left, right) => Date.parse(left) - Date.parse(right)).at(-1) !== state.updatedAt) fail("state.updatedAt does not equal the latest append-only event");
	assertPartialScorecardShape(state.partialScorecard);
	if (canonicalSha256(createPartialScorecard(state.campaign, state.cycles, state.stateRevision, state.updatedAt)) !== canonicalSha256(state.partialScorecard)) fail("partial scorecard verification failed");
}
function verifyShadowCampaignState(value) {
	try {
		assertShadowCampaignState(value);
		return true;
	} catch {
		return false;
	}
}
function createShadowCampaignOutbox(state, previousEnvelopeDigest = null) {
	assertShadowCampaignState(state);
	if (previousEnvelopeDigest !== null) assertDigest(previousEnvelopeDigest, "previousEnvelopeDigest");
	const deployment = state.deploymentHistory.at(-1);
	if (deployment === void 0) fail("campaign has no Deployment revision");
	const idempotencyKey = `shadow-${canonicalSha256([
		state.campaign.campaignId,
		state.stateRevision,
		state.stateDigest
	]).slice(0, 48)}`;
	const body = {
		schemaVersion: SHADOW_OUTBOX_SCHEMA_VERSION,
		kind: "aibaji.shadow-campaign.checkpoint",
		preparedAt: state.updatedAt,
		sequence: state.stateRevision,
		idempotencyKey,
		previousEnvelopeDigest,
		sourceIdentity: {
			campaignId: state.campaign.campaignId,
			releaseId: state.campaign.release.releaseId,
			releaseDigest: state.campaign.release.releaseDigest,
			deploymentId: deployment.deploymentId,
			deploymentDigest: deployment.deploymentDigest
		},
		payload: {
			stateDigest: state.stateDigest,
			partialScorecardDigest: state.partialScorecard.scorecardDigest,
			cycleCount: state.cycles.length,
			cycleDigests: state.cycles.map((cycle) => cycle.cycleDigest)
		},
		truth: {
			...clone(state.campaign.truth),
			transferPrepared: true,
			authenticatedTransfer: false
		},
		ingress: {
			authentication: "required-external",
			authenticated: false
		},
		exclusions: [...SHADOW_OUTBOX_EXCLUSIONS]
	};
	return {
		...body,
		envelopeDigest: canonicalSha256(body)
	};
}
function assertShadowCampaignOutbox(value, state) {
	assertShadowCampaignState(state);
	assertExactKeys(value, "outbox", [
		"schemaVersion",
		"kind",
		"preparedAt",
		"sequence",
		"idempotencyKey",
		"previousEnvelopeDigest",
		"sourceIdentity",
		"payload",
		"truth",
		"ingress",
		"exclusions",
		"envelopeDigest"
	]);
	const outbox = value;
	if (outbox.schemaVersion !== "shadow-campaign-outbox/v1" || outbox.kind !== "aibaji.shadow-campaign.checkpoint") fail("outbox schema or kind is invalid");
	assertTime(outbox.preparedAt, "outbox.preparedAt");
	assertNonNegativeInteger(outbox.sequence, "outbox.sequence");
	assertId(outbox.idempotencyKey, "outbox.idempotencyKey");
	if (outbox.previousEnvelopeDigest !== null) assertDigest(outbox.previousEnvelopeDigest, "outbox.previousEnvelopeDigest");
	assertExactKeys(outbox.sourceIdentity, "outbox.sourceIdentity", [
		"campaignId",
		"releaseId",
		"releaseDigest",
		"deploymentId",
		"deploymentDigest"
	]);
	assertId(outbox.sourceIdentity.campaignId, "outbox.sourceIdentity.campaignId");
	assertId(outbox.sourceIdentity.releaseId, "outbox.sourceIdentity.releaseId");
	assertDigest(outbox.sourceIdentity.releaseDigest, "outbox.sourceIdentity.releaseDigest");
	assertId(outbox.sourceIdentity.deploymentId, "outbox.sourceIdentity.deploymentId");
	assertDigest(outbox.sourceIdentity.deploymentDigest, "outbox.sourceIdentity.deploymentDigest");
	assertExactKeys(outbox.payload, "outbox.payload", [
		"stateDigest",
		"partialScorecardDigest",
		"cycleCount",
		"cycleDigests"
	]);
	assertDigest(outbox.payload.stateDigest, "outbox.payload.stateDigest");
	assertDigest(outbox.payload.partialScorecardDigest, "outbox.payload.partialScorecardDigest");
	assertNonNegativeInteger(outbox.payload.cycleCount, "outbox.payload.cycleCount");
	if (!Array.isArray(outbox.payload.cycleDigests)) fail("outbox.payload.cycleDigests must be an array");
	outbox.payload.cycleDigests.forEach((digest, index) => assertDigest(digest, `outbox.payload.cycleDigests[${index}]`));
	assertExactKeys(outbox.truth, "outbox.truth", [
		"live",
		"recorded",
		"simulated",
		"basis",
		"transferPrepared",
		"authenticatedTransfer"
	]);
	assertTruth({
		live: outbox.truth.live,
		recorded: outbox.truth.recorded,
		simulated: outbox.truth.simulated,
		basis: outbox.truth.basis
	}, "outbox.truth");
	if (outbox.truth.transferPrepared !== true || outbox.truth.authenticatedTransfer !== false) fail("outbox truth cannot claim authenticated transfer");
	assertExactKeys(outbox.ingress, "outbox.ingress", ["authentication", "authenticated"]);
	if (outbox.ingress.authentication !== "required-external" || outbox.ingress.authenticated !== false) fail("outbox ingress is invalid");
	if (!Array.isArray(outbox.exclusions) || !outbox.exclusions.every((item) => typeof item === "string")) fail("outbox exclusions must be strings");
	assertDigest(outbox.envelopeDigest, "outbox.envelopeDigest");
	if (bodyDigest(outbox, "envelopeDigest") !== outbox.envelopeDigest) fail("outbox envelope digest verification failed");
	if (scanSanitizedPayload(outbox).length > 0) fail("outbox redaction scan failed");
	if (canonicalSha256(createShadowCampaignOutbox(state, outbox.previousEnvelopeDigest)) !== canonicalSha256(outbox)) fail("outbox does not bind the campaign checkpoint");
	if (outbox.ingress.authentication !== "required-external" || outbox.ingress.authenticated !== false || outbox.truth.authenticatedTransfer !== false) fail("outbox cannot claim authenticated transfer");
}
function verifyShadowCampaignOutbox(value, state) {
	try {
		assertShadowCampaignOutbox(value, state);
		return true;
	} catch {
		return false;
	}
}
function sealShadowOutboxManifest(input) {
	const { manifestDigest: _ignored, ...body } = input;
	const cloned = clone(body);
	return {
		...cloned,
		manifestDigest: canonicalSha256(cloned)
	};
}
function assertShadowOutboxManifest(value, files) {
	assertExactKeys(value, "manifest", [
		"schemaVersion",
		"createdAt",
		"producer",
		"artifacts",
		"ingressMetadata",
		"exclusions",
		"manifestDigest"
	]);
	const manifest = value;
	if (manifest.schemaVersion !== "shadow-campaign-outbox-manifest/v1") fail("manifest schemaVersion is invalid");
	if (bodyDigest(manifest, "manifestDigest") !== manifest.manifestDigest) fail("manifest digest verification failed");
	if (scanSanitizedPayload(manifest).length > 0) fail("manifest redaction scan failed");
	assertTime(manifest.createdAt, "manifest.createdAt");
	assertExactKeys(manifest.producer, "manifest.producer", [
		"project",
		"sourceBaseCommit",
		"implementation"
	]);
	if (manifest.producer.project !== "dsh-fleet") fail("manifest producer project is invalid");
	if (!/^[a-f0-9]{40,64}$/.test(manifest.producer.sourceBaseCommit)) fail("manifest producer sourceBaseCommit is invalid");
	assertExactKeys(manifest.producer.implementation, "manifest.producer.implementation", ["path", "fileSha256"]);
	if (manifest.producer.implementation.path !== "src/platform/shadow-campaign.ts" || !RELATIVE_PATH.test(manifest.producer.implementation.path)) fail("manifest implementation path is invalid");
	assertDigest(manifest.producer.implementation.fileSha256, "manifest.producer.implementation.fileSha256");
	assertExactKeys(manifest.artifacts, "manifest.artifacts", ["checkpoint", "outbox"]);
	assertExactKeys(manifest.artifacts.checkpoint, "manifest.artifacts.checkpoint", [
		"path",
		"fileSha256",
		"stateDigest"
	]);
	assertExactKeys(manifest.artifacts.outbox, "manifest.artifacts.outbox", [
		"path",
		"fileSha256",
		"envelopeDigest"
	]);
	if (manifest.artifacts.checkpoint.path !== "docs/delivery/experiment-shadow-loop-v1/shadow-campaign-checkpoint.json" || manifest.artifacts.outbox.path !== "docs/delivery/experiment-shadow-loop-v1/shadow-campaign-outbox.json") fail("manifest artifact paths are not canonical");
	assertDigest(manifest.artifacts.checkpoint.fileSha256, "manifest.artifacts.checkpoint.fileSha256");
	assertDigest(manifest.artifacts.checkpoint.stateDigest, "manifest.artifacts.checkpoint.stateDigest");
	assertDigest(manifest.artifacts.outbox.fileSha256, "manifest.artifacts.outbox.fileSha256");
	assertDigest(manifest.artifacts.outbox.envelopeDigest, "manifest.artifacts.outbox.envelopeDigest");
	assertExactKeys(manifest.ingressMetadata, "manifest.ingressMetadata", [
		"campaignId",
		"sequence",
		"idempotencyKey",
		"authentication",
		"authenticated"
	]);
	assertId(manifest.ingressMetadata.campaignId, "manifest.ingressMetadata.campaignId");
	assertNonNegativeInteger(manifest.ingressMetadata.sequence, "manifest.ingressMetadata.sequence");
	assertId(manifest.ingressMetadata.idempotencyKey, "manifest.ingressMetadata.idempotencyKey");
	if (!Array.isArray(manifest.exclusions) || !manifest.exclusions.every((item) => typeof item === "string")) fail("manifest exclusions must be strings");
	if (hashBytes(files.implementation) !== manifest.producer.implementation.fileSha256) fail("manifest implementation SHA does not match");
	if (hashBytes(files.checkpoint) !== manifest.artifacts.checkpoint.fileSha256) fail("manifest checkpoint SHA does not match");
	if (hashBytes(files.outbox) !== manifest.artifacts.outbox.fileSha256) fail("manifest outbox SHA does not match");
	for (const path of [manifest.artifacts.checkpoint.path, manifest.artifacts.outbox.path]) if (!RELATIVE_PATH.test(path)) fail("manifest artifact path must be relative");
	let stateValue;
	let outboxValue;
	try {
		stateValue = JSON.parse(files.checkpoint.toString());
	} catch {
		fail("checkpoint is not valid JSON");
	}
	try {
		outboxValue = JSON.parse(files.outbox.toString());
	} catch {
		fail("outbox is not valid JSON");
	}
	assertShadowCampaignState(stateValue);
	const state = stateValue;
	assertShadowCampaignOutbox(outboxValue, state);
	const outbox = outboxValue;
	if (manifest.createdAt !== state.updatedAt) fail("manifest createdAt does not bind the checkpoint");
	if (manifest.artifacts.checkpoint.stateDigest !== state.stateDigest || manifest.artifacts.outbox.envelopeDigest !== outbox.envelopeDigest) fail("manifest artifact digests do not close");
	if (manifest.ingressMetadata.campaignId !== state.campaign.campaignId || manifest.ingressMetadata.sequence !== outbox.sequence || manifest.ingressMetadata.idempotencyKey !== outbox.idempotencyKey) fail("manifest ingress metadata does not bind the outbox");
	if (manifest.ingressMetadata.authentication !== "required-external" || manifest.ingressMetadata.authenticated !== false) fail("manifest cannot claim authenticated ingress");
	if (new Set(manifest.exclusions).size !== SHADOW_OUTBOX_EXCLUSIONS.length || canonicalSha256([...manifest.exclusions].sort()) !== canonicalSha256([...SHADOW_OUTBOX_EXCLUSIONS])) fail("manifest exclusions are incomplete");
}
function verifyShadowOutboxManifest(value, files) {
	try {
		assertShadowOutboxManifest(value, files);
		return true;
	} catch {
		return false;
	}
}
function assertPreviousArtifacts(value) {
	assertExactKeys(value, "transaction.previousArtifacts", [
		"checkpointFileSha256",
		"outboxFileSha256",
		"manifestFileSha256"
	]);
	for (const key of [
		"checkpointFileSha256",
		"outboxFileSha256",
		"manifestFileSha256"
	]) if (value[key] !== null) assertDigest(value[key], `transaction.previousArtifacts.${key}`);
}
function createShadowCheckpointTransaction(input) {
	assertShadowCampaignState(input.state);
	assertShadowCampaignOutbox(input.outbox, input.state);
	const checkpointText = jsonText(input.state);
	const outboxText = jsonText(input.outbox);
	assertShadowOutboxManifest(input.manifest, {
		checkpoint: checkpointText,
		outbox: outboxText,
		implementation: input.implementation
	});
	const manifestText = jsonText(input.manifest);
	const previousTransactionDigest = input.previousTransactionDigest ?? null;
	if (previousTransactionDigest !== null) assertDigest(previousTransactionDigest, "previousTransactionDigest");
	const previousArtifacts = input.previousArtifacts ?? {
		checkpointFileSha256: null,
		outboxFileSha256: null,
		manifestFileSha256: null
	};
	assertPreviousArtifacts(previousArtifacts);
	const generationId = `shadow-generation-${canonicalSha256([
		input.state.stateDigest,
		input.outbox.envelopeDigest,
		input.manifest.manifestDigest
	]).slice(0, 48)}`;
	const body = {
		schemaVersion: SHADOW_CHECKPOINT_TRANSACTION_SCHEMA_VERSION,
		createdAt: input.state.updatedAt,
		generationId,
		previousTransactionDigest,
		previousArtifacts: clone(previousArtifacts),
		artifacts: {
			checkpoint: {
				path: SHADOW_CAMPAIGN_CHECKPOINT_PATH,
				fileSha256: hashBytes(checkpointText),
				stateDigest: input.state.stateDigest,
				value: clone(input.state)
			},
			outbox: {
				path: SHADOW_CAMPAIGN_OUTBOX_PATH,
				fileSha256: hashBytes(outboxText),
				envelopeDigest: input.outbox.envelopeDigest,
				value: clone(input.outbox)
			},
			manifest: {
				path: SHADOW_CAMPAIGN_MANIFEST_PATH,
				fileSha256: hashBytes(manifestText),
				manifestDigest: input.manifest.manifestDigest,
				value: clone(input.manifest)
			}
		}
	};
	return {
		...body,
		transactionDigest: canonicalSha256(body)
	};
}
function assertShadowCheckpointTransaction(value, implementation) {
	assertExactKeys(value, "transaction", [
		"schemaVersion",
		"createdAt",
		"generationId",
		"previousTransactionDigest",
		"previousArtifacts",
		"artifacts",
		"transactionDigest"
	]);
	const transaction = value;
	if (transaction.schemaVersion !== "shadow-checkpoint-transaction/v1") fail("transaction schemaVersion is invalid");
	assertTime(transaction.createdAt, "transaction.createdAt");
	assertId(transaction.generationId, "transaction.generationId");
	if (transaction.previousTransactionDigest !== null) assertDigest(transaction.previousTransactionDigest, "transaction.previousTransactionDigest");
	assertPreviousArtifacts(transaction.previousArtifacts);
	assertExactKeys(transaction.artifacts, "transaction.artifacts", [
		"checkpoint",
		"outbox",
		"manifest"
	]);
	assertExactKeys(transaction.artifacts.checkpoint, "transaction.artifacts.checkpoint", [
		"path",
		"fileSha256",
		"stateDigest",
		"value"
	]);
	assertExactKeys(transaction.artifacts.outbox, "transaction.artifacts.outbox", [
		"path",
		"fileSha256",
		"envelopeDigest",
		"value"
	]);
	assertExactKeys(transaction.artifacts.manifest, "transaction.artifacts.manifest", [
		"path",
		"fileSha256",
		"manifestDigest",
		"value"
	]);
	if (transaction.artifacts.checkpoint.path !== "docs/delivery/experiment-shadow-loop-v1/shadow-campaign-checkpoint.json" || transaction.artifacts.outbox.path !== "docs/delivery/experiment-shadow-loop-v1/shadow-campaign-outbox.json" || transaction.artifacts.manifest.path !== "docs/delivery/experiment-shadow-loop-v1/shadow-campaign-outbox-manifest.json") fail("transaction artifact paths are not canonical");
	assertDigest(transaction.artifacts.checkpoint.fileSha256, "transaction.artifacts.checkpoint.fileSha256");
	assertDigest(transaction.artifacts.checkpoint.stateDigest, "transaction.artifacts.checkpoint.stateDigest");
	assertDigest(transaction.artifacts.outbox.fileSha256, "transaction.artifacts.outbox.fileSha256");
	assertDigest(transaction.artifacts.outbox.envelopeDigest, "transaction.artifacts.outbox.envelopeDigest");
	assertDigest(transaction.artifacts.manifest.fileSha256, "transaction.artifacts.manifest.fileSha256");
	assertDigest(transaction.artifacts.manifest.manifestDigest, "transaction.artifacts.manifest.manifestDigest");
	assertDigest(transaction.transactionDigest, "transaction.transactionDigest");
	if (bodyDigest(transaction, "transactionDigest") !== transaction.transactionDigest) fail("transaction digest verification failed");
	if (scanSanitizedPayload(transaction).length > 0) fail("transaction redaction scan failed");
	const state = transaction.artifacts.checkpoint.value;
	const outbox = transaction.artifacts.outbox.value;
	const manifest = transaction.artifacts.manifest.value;
	assertShadowCampaignState(state);
	assertShadowCampaignOutbox(outbox, state);
	const checkpointText = jsonText(state);
	const outboxText = jsonText(outbox);
	const manifestText = jsonText(manifest);
	assertShadowOutboxManifest(manifest, {
		checkpoint: checkpointText,
		outbox: outboxText,
		implementation
	});
	if (transaction.artifacts.checkpoint.fileSha256 !== hashBytes(checkpointText) || transaction.artifacts.checkpoint.stateDigest !== state.stateDigest) fail("transaction checkpoint binding is invalid");
	if (transaction.artifacts.outbox.fileSha256 !== hashBytes(outboxText) || transaction.artifacts.outbox.envelopeDigest !== outbox.envelopeDigest) fail("transaction outbox binding is invalid");
	if (transaction.artifacts.manifest.fileSha256 !== hashBytes(manifestText) || transaction.artifacts.manifest.manifestDigest !== manifest.manifestDigest) fail("transaction manifest binding is invalid");
	if (transaction.createdAt !== state.updatedAt) fail("transaction createdAt does not bind the checkpoint");
	const expectedGenerationId = `shadow-generation-${canonicalSha256([
		state.stateDigest,
		outbox.envelopeDigest,
		manifest.manifestDigest
	]).slice(0, 48)}`;
	if (transaction.generationId !== expectedGenerationId) fail("transaction generationId is not deterministic");
}
function verifyShadowCheckpointTransaction(value, implementation) {
	try {
		assertShadowCheckpointTransaction(value, implementation);
		return true;
	} catch {
		return false;
	}
}
//#endregion
export { AGENT_DEPLOYMENT_SCHEMA_VERSION, AGENT_RELEASE_SCHEMA_VERSION, EXPERIMENT_SUITE_SCHEMA_VERSION, MINIMUM_SHADOW_DURATION_MS, NATIVE_BUNDLE_KIND, NATIVE_BUNDLE_SCHEMA_ID, NATIVE_BUNDLE_SCHEMA_VERSION, NATIVE_TRANSFER_MANIFEST_SCHEMA_VERSION, NativeContractError, REQUIRED_NATIVE_TRANSFER_EXCLUSIONS, RUN_RECORD_SCHEMA_VERSION, SANITIZED_ENVELOPE_SCHEMA_VERSION, SCORECARD_SCHEMA_VERSION, SHADOW_CAMPAIGN_CHECKPOINT_PATH, SHADOW_CAMPAIGN_IMPLEMENTATION_PATH, SHADOW_CAMPAIGN_MANIFEST_PATH, SHADOW_CAMPAIGN_OUTBOX_PATH, SHADOW_CAMPAIGN_PROJECT, SHADOW_CAMPAIGN_STATE_SCHEMA_VERSION, SHADOW_CAMPAIGN_TRANSACTION_PATH, SHADOW_CHECKPOINT_TRANSACTION_SCHEMA_VERSION, SHADOW_CYCLE_SCHEMA_VERSION, SHADOW_OUTBOX_EXCLUSIONS, SHADOW_OUTBOX_MANIFEST_SCHEMA_VERSION, SHADOW_OUTBOX_SCHEMA_VERSION, SHADOW_SCORECARD_SCHEMA_VERSION, appendShadowCycle, appendShadowDeploymentRevision, applyStoredPlan, assertNativeExperimentBundle, assertNativeTransferManifest, assertShadowCampaignOutbox, assertShadowCampaignState, assertShadowCheckpointTransaction, assertShadowOutboxManifest, callAgent, canonicalJson, canonicalSha256, collectFleetUpdates, computeProfileHash, createAgentClient, createAgentPlan, createExperimentScorecard, createFleetPlan, createShadowCampaign, createShadowCampaignOutbox, createShadowCheckpointTransaction, createStoredPlan, createUpdateMonitor, exactSourceKind, inspectAgent, isSupportedDshVersion, parseAgentConfig, parseFleetManifest, projectLegacyReleaseManifest, promoteAgentDeployment, readAction, readAgentConfig, reconcileFleet, runExperiment, scanSanitizedPayload, sealExperimentSuite, sealNativeTransferManifest, sealReleaseManifest, sealSanitizedEnvelope, sealShadowOutboxManifest, sha256Canonical, splitLegacyReleaseManifest, systemUpdateProbe, validateAgentTarget, validateFleetPlan, validateFleetPlanApproval, verifyAgentDeployment, verifyExperimentRunRecord, verifyExperimentScorecard, verifyExperimentSuite, verifyImmutableAgentRelease, verifyNativeExperimentBundle, verifyNativeTransferManifest, verifyReleaseManifest, verifySanitizedEnvelope, verifyShadowCampaignOutbox, verifyShadowCampaignState, verifyShadowCheckpointTransaction, verifyShadowOutboxManifest };
