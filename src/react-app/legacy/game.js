
(() => {
  const canvas = document.getElementById("game-canvas");
  // alpha:false skips per-frame transparency compositing against the page —
  // the gradient sky covers the canvas every frame so transparency is wasted work.
  const ctx = canvas.getContext("2d", { alpha: false });

  const timeLeftEl = document.getElementById("time-left");
  const livesLeftEl = document.getElementById("lives-left");
  const currentHeightEl = document.getElementById("current-height");
  const summitProgressTextEl = document.getElementById("summit-progress-text");
  const summitProgressFillEl = document.getElementById("summit-progress-fill");
  const summitRecordMarkerEl = document.getElementById("summit-record-marker");
  const countdownEl = document.getElementById("countdown");

  const overlayEl = document.getElementById("overlay");
  const overlayTitleEl = document.getElementById("overlay-title");
  const overlayMessageEl = document.getElementById("overlay-message");
  const overlayButtonEl = document.getElementById("overlay-button");
  const accountTierEl = document.getElementById("account-tier");
  const characterColorEl = document.getElementById("character-color");
  const developerModeEl = document.getElementById("developer-mode");
  const lobbyNoteEl = document.getElementById("lobby-note");
  // New home-screen card refs (added in the player-experience overhaul).
  // Querying lazily inside refreshLobbyUi would force a getElementById on
  // every refresh; cache once at module init like the rest of the HUD refs.
  const lobbyCardDateEl = document.getElementById("lobby-card-date");
  const lobbyStatGoalEl = document.getElementById("lobby-stat-goal");
  const lobbyStatSeedEl = document.getElementById("lobby-stat-seed");
  const lobbyStatBestEl = document.getElementById("lobby-stat-best");
  const lobbyStatQuotaEl = document.getElementById("lobby-stat-quota");
  const lobbyConfigEl = document.getElementById("lobby-config");
  const lobbyCustomizeBtn = document.getElementById("lobby-customize");
  const lobbyControlsToggleBtn = document.getElementById("lobby-controls-toggle");
  const lobbyControlsEl = document.getElementById("lobby-controls");
  // Post-run screen refs.
  const postrunCardEl = document.getElementById("postrun-card");
  const postrunEyebrowEl = document.getElementById("postrun-eyebrow");
  const postrunTimeEl = document.getElementById("postrun-time");
  const postrunRowsEl = document.getElementById("postrun-rows");
  const postrunLeaderboardListEl = document.getElementById("postrun-leaderboard-list");
  const postrunMainMenuBtn = document.getElementById("postrun-main-menu");
  const postrunLevelSelectorBtn = document.getElementById("postrun-level-selector");
  // Placement banner — populated async from the /run/submit response
  // (placement block) or, on retry / fallback, from /placement/today.
  const postrunPlacementEl = document.getElementById("postrun-placement");
  const postrunPlacementHeadlineEl = document.getElementById(
    "postrun-placement-headline",
  );
  const postrunPlacementSubEl = document.getElementById("postrun-placement-sub");
  const ecosystem = window.SkySprintEcosystem ?? null;

  const MAX_LIVES = 5;
  const FIXED_STEP = 1 / 120;
  const DEFAULT_SUMMIT_GOAL_METERS = 420;
  const DAILY_STANDARD_ATTEMPTS = 3;
  const DAILY_PREMIUM_ATTEMPTS = 10;
  const DAILY_ATTEMPT_HISTORY_DAYS = 45;
  const STREAK_MAX_DEATHS = 2;
  const STREAK_TARGET_DAYS = 3;

  const PLAYER_WIDTH = 28;
  const PLAYER_HEIGHT = 40;

  const GRAVITY_ASCEND = 1960;
  const GRAVITY_DESCEND = 2480;
  const GROUND_POUND_GRAVITY = 4300;
  const APEX_GRAVITY_MULT = 0.72;
  const APEX_VELOCITY_WINDOW = 170;

  const MAX_FALL = 1320;
  const MOVE_ACCEL_GROUND = 2900;
  const MOVE_ACCEL_AIR = 2100;
  const MAX_MOVE_SPEED = 365;
  const GROUND_DAMPING = 16;
  const ICE_DAMPING = 3.8;
  const AIR_DAMPING = 1.55;

  const JUMP_SPEED = 875;
  const DOUBLE_JUMP_SPEED = 840;
  const WALL_JUMP_SPEED_X = 500;
  const WALL_JUMP_SPEED_Y = 820;
  const WALL_SLIDE_SPEED = 185;
  const COYOTE_TIME = 0.12;
  const JUMP_BUFFER = 0.12;
  const JUMP_CUT = 0.48;
  const LANDING_EDGE_FORGIVENESS = 8;

  const DASH_SPEED = 690;
  const DASH_TIME = 0.12;
  const DASH_COOLDOWN = 0.16;

  const GROUND_POUND_START_SPEED = 930;
  const GROUND_POUND_IMPACT_SHAKE = 11;

  const CRUMBLE_DELAY_SECONDS = 0.34;
  const CRUMBLE_RESPAWN_SECONDS = 2.25;
  const RESPAWN_INVULN_SECONDS = 1.15;
  const FALL_LIFE_LOSS_DISTANCE = 640;

  const COUNTDOWN_NUMBERS_SECONDS = 3;
  const COUNTDOWN_GO_SECONDS = 0.65;
  const COUNTDOWN_TOTAL_SECONDS = COUNTDOWN_NUMBERS_SECONDS + COUNTDOWN_GO_SECONDS;

  const EARLY_RAMP_SECONDS = 10;
  const EARLY_RAMP_PIXELS = 600;

  // ───── Generation reachability bounds ─────────────────────────────────
  // Hard caps on row-to-row platform offsets so the generator can never
  // produce an unreachable gap. Numbers are chosen conservatively against
  // the *basic* player loadout (no dash, no double-jump, jumping from rest):
  //
  //   Single jump apex height
  //     = JUMP_SPEED² / (2 · GRAVITY_ASCEND)
  //     = 875² / (2 · 1960)  ≈ 195 px
  //   Apex window (vy<170 with 0.72× gravity) extends airtime by ~0.24s,
  //   during which horizontal travel at MAX_MOVE_SPEED reaches ~88 px more.
  //   Practical horizontal jump range from rest, walking → jumping at full
  //   speed: ~250 px center-to-center on flat ground.
  //
  // Capping below those theoretical limits gives the player breathing room
  // (reaction time, hazard avoidance, imperfect control) without trivialising
  // the climb.  Tighter caps also reduce branch-path drift over many rows.
  const MAX_REACH_VERTICAL = 168;
  const MAX_REACH_HORIZONTAL = 220;
  const HEIGHT_DIFFICULTY_RAMP_PX = 3200;
  const TIME_DIFFICULTY_RAMP_SECONDS = 60;
  const BIOME_SHIFT_ZONE_ALTITUDE = 600;
  const BIOME_FRACTURE_ZONE_ALTITUDE = 1500;
  const BIOME_HAZARD_RUN_ALTITUDE = 2550;
  const ZIP_ATTACH_DISTANCE = 14;

  const HITSTOP_DAMAGE_SECONDS = 0.07;
  const HITSTOP_HARD_LAND_SECONDS = 0.022;
  const CELEBRATION_DURATION_SECONDS = 6.2;

  const PLAYER_PROFILE_STORAGE_KEY = "sky_sprint_player_profile_v1";

  const TUNING_STORAGE_KEY = "sky_sprint_tuning_v1";
  const TUNING_PROFILES_STORAGE_KEY = "sky_sprint_tuning_profiles_v1";
  const TUNING_DEFAULT_PROFILE_KEY = "sky_sprint_tuning_default_profile_v1";

  const DEFAULT_TUNING = {
    global: {
      spawnRateMultiplier: 1,
      platformGapScale: 1,
      platformWidthScale: 1,
      objectSizeScale: 1,
      objectSpeedScale: 1,
    },
    platforms: {
      movingChanceMultiplier: 1,
      onewayChanceMultiplier: 1,
      sidePlatformChanceMultiplier: 1,
      crumblyChanceMultiplier: 1,
      blinkChanceMultiplier: 1,
      movingAmplitudeScale: 1,
      movingSpeedScale: 1,
      crumbleDelaySeconds: CRUMBLE_DELAY_SECONDS,
      crumbleRespawnSeconds: CRUMBLE_RESPAWN_SECONDS,
      blinkCycleSpeedScale: 1,
    },
    surfaces: {
      iceChanceMultiplier: 1,
      conveyorChanceMultiplier: 1,
      iceDamping: ICE_DAMPING,
      conveyorSpeed: 235,
    },
    assists: {
      springChanceMultiplier: 1,
      bounceChanceMultiplier: 1,
      launcherChanceMultiplier: 1,
      springVerticalBoost: 1040,
      springHorizontalDamp: 0.7,
      bounceHorizontalBoost: 520,
      bounceVerticalBoost: 760,
      launcherHorizontalBoost: 260,
      launcherVerticalBoost: 1240,
      triggerCooldown: 0.24,
    },
    zones: {
      zoneChanceMultiplier: 1,
      windShare: 0.5,
      windForceScale: 1,
      windZoneSizeScale: 1,
      lowGravityMin: 0.52,
      lowGravityMax: 0.7,
      lowGravZoneSizeScale: 1,
    },
    traversal: {
      stickyWallChanceMultiplier: 1,
      stickyWallHeightScale: 1,
      stickyWallWidthScale: 1,
      ziplineChanceMultiplier: 1,
      ziplineSpeedScale: 1,
      ziplineAttachDistance: ZIP_ATTACH_DISTANCE,
    },
    hazards: {
      sawChanceMultiplier: 1,
      sawRadiusScale: 1,
      sawSpeedScale: 1,
      sawAmplitudeScale: 1,
      laserChanceMultiplier: 1,
      laserThicknessScale: 1,
      laserCycleSpeedScale: 1,
      laserLengthScale: 1,
      laserWarnDurationScale: 1,
      laserActiveDurationScale: 1,
      oscSpikeChanceMultiplier: 1,
      oscSpikeSizeScale: 1,
      oscSpikeSpeedScale: 1,
      oscSpikeAmplitudeScale: 1,
      firebarChanceMultiplier: 1,
      firebarLengthScale: 1,
      firebarSpeedScale: 1,
      firebarThicknessScale: 1,
    },
    enemies: {
      patrollerChanceMultiplier: 1,
      patrollerSpeedScale: 1,
      patrollerSizeScale: 1,
      jumperChanceMultiplier: 1,
      jumperSpeedScale: 1,
      jumperSizeScale: 1,
      jumperHeightScale: 1,
      shooterChanceMultiplier: 1,
      shooterCadenceScale: 1,
      shooterProjectileSpeedScale: 1,
      shooterSizeScale: 1,
      shooterChargeTimeScale: 1,
      chaserChanceMultiplier: 1,
      chaserSpeedScale: 1,
      chaserSizeScale: 1,
      projectileRadiusScale: 1,
    },
    rules: {
      maxLives: MAX_LIVES,
      respawnInvulnSeconds: RESPAWN_INVULN_SECONDS,
      fallLifeLossDistance: FALL_LIFE_LOSS_DISTANCE,
      summitGoalMeters: DEFAULT_SUMMIT_GOAL_METERS,
    },
  };

  const TUNING_CONTROL_SECTIONS = [
    {
      title: "Global",
      controls: [
        { path: "global.spawnRateMultiplier", label: "Overall spawn rate", min: 0, max: 3, step: 0.05, detail: "How often anything spawns. 1.0 is default; 2.0 spawns roughly twice as much, 0.5 half." },
        { path: "global.platformGapScale", label: "Platform gap", min: 0.65, max: 1.6, step: 0.01, detail: "Vertical distance between platform rows. Higher = bigger jumps required." },
        { path: "global.platformWidthScale", label: "Platform width", min: 0.6, max: 1.7, step: 0.01, detail: "How wide every platform is. Higher = easier to land on." },
        { path: "global.objectSizeScale", label: "Hazard & enemy size", min: 0.6, max: 1.8, step: 0.01, detail: "Size of saws, springs, enemies, and other non-platform objects." },
        { path: "global.objectSpeedScale", label: "Hazard & enemy speed", min: 0.5, max: 2.5, step: 0.01, detail: "Movement speed of moving entities (saws, patrollers, firebars, projectiles)." },
      ],
    },
    {
      title: "Platforms",
      controls: [
        { path: "platforms.movingChanceMultiplier", label: "Moving Spawn Rate", min: 0, max: 3, step: 0.05, detail: "Frequency of moving platforms." },
        { path: "platforms.onewayChanceMultiplier", label: "One-way Spawn Rate", min: 0, max: 3, step: 0.05, detail: "Frequency of drop-through platforms." },
        { path: "platforms.sidePlatformChanceMultiplier", label: "Side platform spawn rate", min: 0, max: 3, step: 0.05, detail: "Helper 'wing' platforms placed beside main platforms. 0 disables them." },
        { path: "platforms.crumblyChanceMultiplier", label: "Crumbly Spawn Rate", min: 0, max: 3, step: 0.05, detail: "Frequency of crumbling platforms." },
        { path: "platforms.blinkChanceMultiplier", label: "Blink Spawn Rate", min: 0, max: 3, step: 0.05, detail: "Frequency of blink platforms." },
        { path: "platforms.movingAmplitudeScale", label: "Moving Amplitude Scale", min: 0.4, max: 2.5, step: 0.01, detail: "How far moving platforms travel." },
        { path: "platforms.movingSpeedScale", label: "Moving Speed Scale", min: 0.4, max: 2.5, step: 0.01, detail: "How fast moving platforms shift." },
        { path: "platforms.crumbleDelaySeconds", label: "Crumbly Delay (s)", min: 0.05, max: 2, step: 0.01, detail: "Delay before a touched crumbly platform falls." },
        { path: "platforms.crumbleRespawnSeconds", label: "Crumbly Respawn (s)", min: 0.2, max: 6, step: 0.05, detail: "Time for fallen crumbly platforms to return." },
        { path: "platforms.blinkCycleSpeedScale", label: "Blink Cycle Speed Scale", min: 0.4, max: 3, step: 0.01, detail: "Higher means faster blink on/off cycles." },
      ],
    },
    {
      title: "Surfaces",
      controls: [
        { path: "surfaces.iceChanceMultiplier", label: "Ice Spawn Rate", min: 0, max: 3, step: 0.05, detail: "Frequency of ice platform surfaces." },
        { path: "surfaces.conveyorChanceMultiplier", label: "Conveyor Spawn Rate", min: 0, max: 3, step: 0.05, detail: "Frequency of conveyor surfaces." },
        { path: "surfaces.iceDamping", label: "Ice Damping", min: 0.2, max: 16, step: 0.05, detail: "Lower means more slippery." },
        { path: "surfaces.conveyorSpeed", label: "Conveyor Speed", min: 0, max: 600, step: 1, detail: "Horizontal push from conveyor surfaces." },
      ],
    },
    {
      title: "Assists",
      controls: [
        { path: "assists.springChanceMultiplier", label: "Spring Spawn Rate", min: 0, max: 3, step: 0.05, detail: "Frequency of spring pads." },
        { path: "assists.bounceChanceMultiplier", label: "Bounce Spawn Rate", min: 0, max: 3, step: 0.05, detail: "Frequency of directional bounce pads." },
        { path: "assists.launcherChanceMultiplier", label: "Launcher Spawn Rate", min: 0, max: 3, step: 0.05, detail: "Frequency of launcher pads." },
        { path: "assists.springVerticalBoost", label: "Spring Vertical Boost", min: 300, max: 2200, step: 10, detail: "Vertical velocity boost from spring." },
        { path: "assists.springHorizontalDamp", label: "Spring Horizontal Damp", min: 0, max: 1, step: 0.01, detail: "Horizontal speed retention after spring." },
        { path: "assists.bounceHorizontalBoost", label: "Bounce Horizontal Boost", min: 100, max: 1600, step: 10, detail: "Horizontal velocity from bounce pad." },
        { path: "assists.bounceVerticalBoost", label: "Bounce Vertical Boost", min: 200, max: 1800, step: 10, detail: "Vertical boost from bounce pad." },
        { path: "assists.launcherHorizontalBoost", label: "Launcher Horizontal Boost", min: 0, max: 1200, step: 10, detail: "Horizontal launch from launcher." },
        { path: "assists.launcherVerticalBoost", label: "Launcher Vertical Boost", min: 300, max: 2600, step: 10, detail: "Vertical launch from launcher." },
        { path: "assists.triggerCooldown", label: "Assist re-trigger delay (s)", min: 0, max: 1.2, step: 0.01, detail: "Seconds an assist (spring/bounce/launcher) waits before it can fire again. Prevents accidental double-launches." },
      ],
    },
    {
      title: "Zones",
      controls: [
        { path: "zones.zoneChanceMultiplier", label: "Zone Spawn Rate", min: 0, max: 3, step: 0.05, detail: "Frequency of special force zones." },
        { path: "zones.windShare", label: "Wind Share", min: 0, max: 1, step: 0.01, detail: "0 = all low-gravity, 1 = all wind zones." },
        { path: "zones.windForceScale", label: "Wind Force Scale", min: 0, max: 3, step: 0.01, detail: "Strength of wind zone force." },
        { path: "zones.windZoneSizeScale", label: "Wind Zone Size", min: 0.4, max: 3, step: 0.05, detail: "Footprint of wind zones — scales both width and height." },
        { path: "zones.lowGravityMin", label: "Low-Gravity Min", min: 0.1, max: 1, step: 0.01, detail: "Minimum gravity multiplier in low-gravity zones." },
        { path: "zones.lowGravityMax", label: "Low-Gravity Max", min: 0.1, max: 1, step: 0.01, detail: "Maximum gravity multiplier in low-gravity zones." },
        { path: "zones.lowGravZoneSizeScale", label: "Low-Gravity Zone Size", min: 0.4, max: 3, step: 0.05, detail: "Footprint of low-gravity zones — scales both width and height." },
      ],
    },
    {
      title: "Traversal",
      controls: [
        { path: "traversal.stickyWallChanceMultiplier", label: "Sticky Wall Spawn Rate", min: 0, max: 3, step: 0.05, detail: "Frequency of wall-slide walls." },
        { path: "traversal.stickyWallHeightScale", label: "Sticky Wall Height Scale", min: 0.4, max: 2.5, step: 0.01, detail: "Height scale for sticky walls." },
        { path: "traversal.stickyWallWidthScale", label: "Sticky Wall Width Scale", min: 0.4, max: 2.5, step: 0.05, detail: "How thick the wall is — affects collision footprint." },
        { path: "traversal.ziplineChanceMultiplier", label: "Zipline Spawn Rate", min: 0, max: 3, step: 0.05, detail: "Frequency of ziplines." },
        { path: "traversal.ziplineSpeedScale", label: "Zipline Speed Scale", min: 0.3, max: 3, step: 0.01, detail: "Ride speed multiplier for ziplines." },
        { path: "traversal.ziplineAttachDistance", label: "Zipline Attach Distance", min: 4, max: 40, step: 1, detail: "How close player must be to latch on." },
      ],
    },
    {
      title: "Hazards",
      controls: [
        { path: "hazards.sawChanceMultiplier", label: "Saw Spawn Rate", min: 0, max: 3, step: 0.05, detail: "Frequency of moving saw hazards." },
        { path: "hazards.sawRadiusScale", label: "Saw Radius Scale", min: 0.4, max: 2.5, step: 0.01, detail: "Size scale for saw blades." },
        { path: "hazards.sawSpeedScale", label: "Saw Speed Scale", min: 0.3, max: 3, step: 0.01, detail: "Rotation + horizontal travel speed multiplier for saws." },
        { path: "hazards.sawAmplitudeScale", label: "Saw Path Distance", min: 0, max: 3, step: 0.05, detail: "How far each saw swings horizontally from its anchor. 0 = stationary saw." },
        { path: "hazards.laserChanceMultiplier", label: "Laser Spawn Rate", min: 0, max: 3, step: 0.05, detail: "Frequency of line laser hazards." },
        { path: "hazards.laserThicknessScale", label: "Laser Thickness Scale", min: 0.4, max: 2.5, step: 0.01, detail: "Collision/visual thickness scale for lasers." },
        { path: "hazards.laserCycleSpeedScale", label: "Laser Cycle Speed Scale", min: 0.3, max: 3, step: 0.01, detail: "Warning/active/cooldown tempo multiplier." },
        { path: "hazards.laserLengthScale", label: "Laser Length", min: 0.3, max: 3, step: 0.05, detail: "How long the laser beam is. 1.0 ≈ 200 px in-game." },
        { path: "hazards.laserWarnDurationScale", label: "Laser Warning Duration", min: 0.2, max: 3, step: 0.05, detail: "How long the dashed warning shows before the beam goes hot. Higher = more reaction time." },
        { path: "hazards.laserActiveDurationScale", label: "Laser Active Duration", min: 0.2, max: 3, step: 0.05, detail: "How long the beam stays lethal once active. Higher = harder to slip through." },
        { path: "hazards.oscSpikeChanceMultiplier", label: "Osc Spike Spawn Rate", min: 0, max: 3, step: 0.05, detail: "Frequency of oscillating spike blocks." },
        { path: "hazards.oscSpikeSizeScale", label: "Osc Spike Size Scale", min: 0.4, max: 2.5, step: 0.01, detail: "Size scale for oscillating spikes." },
        { path: "hazards.oscSpikeSpeedScale", label: "Osc Spike Speed Scale", min: 0.3, max: 3, step: 0.01, detail: "Vertical oscillation speed multiplier." },
        { path: "hazards.oscSpikeAmplitudeScale", label: "Osc Spike Path Distance", min: 0, max: 3, step: 0.05, detail: "How far each spike block bobs vertically from its anchor. 0 = stationary." },
        { path: "hazards.firebarChanceMultiplier", label: "Firebar Spawn Rate", min: 0, max: 3, step: 0.05, detail: "Frequency of rotating firebars." },
        { path: "hazards.firebarLengthScale", label: "Firebar Length Scale", min: 0.4, max: 2.5, step: 0.01, detail: "Length scale for firebars." },
        { path: "hazards.firebarSpeedScale", label: "Firebar Speed Scale", min: 0.3, max: 3, step: 0.01, detail: "Rotation speed multiplier." },
        { path: "hazards.firebarThicknessScale", label: "Firebar Thickness", min: 0.4, max: 2.5, step: 0.05, detail: "How thick the rotating bar is — bigger collision footprint." },
      ],
    },
    {
      title: "Enemies",
      controls: [
        { path: "enemies.patrollerChanceMultiplier", label: "Patroller Spawn Rate", min: 0, max: 3, step: 0.05, detail: "Frequency of patrol enemies." },
        { path: "enemies.patrollerSpeedScale", label: "Patroller Speed Scale", min: 0.3, max: 3, step: 0.01, detail: "Movement speed multiplier for patrollers." },
        { path: "enemies.patrollerSizeScale", label: "Patroller Size", min: 0.4, max: 2.5, step: 0.05, detail: "Per-enemy size multiplier on top of the global hazard-and-enemy size scale." },
        { path: "enemies.jumperChanceMultiplier", label: "Jumper Spawn Rate", min: 0, max: 3, step: 0.05, detail: "Frequency of jumping enemies." },
        { path: "enemies.jumperSpeedScale", label: "Jumper Speed Scale", min: 0.3, max: 3, step: 0.01, detail: "Jump cadence (how often they jump). Speed of horizontal sway scales with this too." },
        { path: "enemies.jumperSizeScale", label: "Jumper Size", min: 0.4, max: 2.5, step: 0.05, detail: "Per-enemy size multiplier independent of the global." },
        { path: "enemies.jumperHeightScale", label: "Jumper Jump Height", min: 0.3, max: 3, step: 0.05, detail: "How high jumpers leap. Independent from cadence." },
        { path: "enemies.shooterChanceMultiplier", label: "Shooter Spawn Rate", min: 0, max: 3, step: 0.05, detail: "Frequency of shooter enemies." },
        { path: "enemies.shooterCadenceScale", label: "Shooter Cadence Scale", min: 0.3, max: 3, step: 0.01, detail: "Higher means faster shot cadence." },
        { path: "enemies.shooterProjectileSpeedScale", label: "Projectile Speed Scale", min: 0.3, max: 3, step: 0.01, detail: "Speed multiplier for shooter projectiles." },
        { path: "enemies.shooterSizeScale", label: "Shooter Size", min: 0.4, max: 2.5, step: 0.05, detail: "Per-enemy size multiplier independent of the global." },
        { path: "enemies.shooterChargeTimeScale", label: "Shooter Charge Time", min: 0.3, max: 3, step: 0.05, detail: "How long shooters telegraph before firing. Higher = more reaction time for the player." },
        { path: "enemies.chaserChanceMultiplier", label: "Chaser Spawn Rate", min: 0, max: 3, step: 0.05, detail: "Frequency of chasing enemies." },
        { path: "enemies.chaserSpeedScale", label: "Chaser Speed Scale", min: 0.3, max: 3, step: 0.01, detail: "Acceleration/top-speed multiplier for chasers." },
        { path: "enemies.chaserSizeScale", label: "Chaser Size", min: 0.4, max: 2.5, step: 0.05, detail: "Per-enemy size multiplier independent of the global." },
        { path: "enemies.projectileRadiusScale", label: "Projectile Radius Scale", min: 0.3, max: 2, step: 0.01, detail: "Collision size scale for enemy shots." },
      ],
    },
    {
      title: "Rules",
      controls: [
        { path: "rules.summitGoalMeters", label: "Summit height (m)", min: 120, max: 2500, step: 5, detail: "How high the player has to climb to finish the run." },
        { path: "rules.maxLives", label: "Lives at start", min: 1, max: 20, step: 1, detail: "Hearts the player starts the run with. Loss = run ends." },
        { path: "rules.respawnInvulnSeconds", label: "Invulnerability after death (s)", min: 0, max: 5, step: 0.05, detail: "Seconds the player can't be hit after respawning, so a hazard can't double-kill them." },
        { path: "rules.fallLifeLossDistance", label: "Fall before life lost (px)", min: 80, max: 2000, step: 5, detail: "How far below the last checkpoint the player can drop before losing a life." },
      ],
    },
  ];

  const OBJECT_LEGEND_SECTIONS = [
    {
      title: "Platforms",
      entries: [
        { name: "Static Platform", detail: "Baseline safe footing. Frequency rises when moving/one-way rates are reduced." },
        { name: "Moving Platform", detail: "Horizontal oscillation. Tune chance, amplitude, and speed." },
        { name: "One-way Platform", detail: "Land from above, drop through with down+jump." },
        { name: "Crumbly Platform", detail: "Falls after contact, then respawns. Tune delay and respawn timer." },
        { name: "Blink Platform", detail: "Phases in/out. Tune chance and cycle speed." },
        { name: "Ice Surface", detail: "Low friction surface. Tune frequency and damping." },
        { name: "Conveyor Surface", detail: "Applies horizontal push. Tune frequency and force." },
      ],
    },
    {
      title: "Traversal / Support",
      entries: [
        { name: "Spring Pad", detail: "Vertical boost assist. Tune chance and launch power." },
        { name: "Bounce Pad", detail: "Directional horizontal+vertical launch. Tune chance and boost values." },
        { name: "Launcher Pad", detail: "Strong vertical launcher with lateral kick." },
        { name: "Wind Zone", detail: "Applies directional force while inside. Tune frequency/type mix and wind scale." },
        { name: "Low-Gravity Zone", detail: "Reduces gravity while inside. Tune min/max gravity multipliers." },
        { name: "Sticky Wall", detail: "Enables wall slide/jump play. Tune chance and wall height." },
        { name: "Zipline", detail: "Attach while airborne and ride along cable. Tune chance, ride speed, and attach distance." },
        { name: "Checkpoint Marker", detail: "Latest safe non-temporary landing used for respawn." },
        { name: "Start Line", detail: "Race timer starts when crossing upward. Placed after opening platforms." },
        { name: "Finish Line", detail: "Summit completion line. Crossing it ends the run with a finish time." },
        { name: "Countdown Barrier", detail: "Prevents climbing past first gate during 3-2-1-Go." },
      ],
    },
    {
      title: "Hazards",
      entries: [
        { name: "Saw", detail: "Moving circular hazard. Tune chance, radius, and move speed." },
        { name: "Laser", detail: "Warn-then-active line hazard. Tune chance, thickness, and cycle tempo." },
        { name: "Oscillating Spike", detail: "Vertical oscillating spike block. Tune chance, size, and speed." },
        { name: "Firebar", detail: "Rotating bar hazard. Tune chance, length, and rotation speed." },
      ],
    },
    {
      title: "Enemies",
      entries: [
        { name: "Patroller", detail: "Walks platform edges. Tune spawn chance and movement speed." },
        { name: "Jumper", detail: "Periodic jumps on a platform. Tune chance and cadence/speed." },
        { name: "Shooter", detail: "Fires aimed projectiles at player. Tune chance, cadence, projectile speed and size." },
        { name: "Chaser", detail: "Airborne pursuer that steers toward player. Tune chance and pursuit speed." },
        { name: "Enemy Projectile", detail: "Spawned by shooters. Tune speed and collision radius." },
      ],
    },
  ];

  const LEGEND_ICON_BY_NAME = {
    "Static Platform": "platform_static",
    "Moving Platform": "platform_moving",
    "One-way Platform": "platform_oneway",
    "Crumbly Platform": "platform_crumbly",
    "Blink Platform": "platform_blink",
    "Ice Surface": "surface_ice",
    "Conveyor Surface": "surface_conveyor",
    "Spring Pad": "assist_spring",
    "Bounce Pad": "assist_bounce",
    "Launcher Pad": "assist_launcher",
    "Wind Zone": "zone_wind",
    "Low-Gravity Zone": "zone_lowgrav",
    "Sticky Wall": "traversal_wall",
    Zipline: "traversal_zipline",
    "Checkpoint Marker": "checkpoint",
    "Start Line": "start_line",
    "Finish Line": "finish_line",
    "Countdown Barrier": "countdown_barrier",
    Saw: "hazard_saw",
    Laser: "hazard_laser",
    "Oscillating Spike": "hazard_spike",
    Firebar: "hazard_firebar",
    Patroller: "enemy_patroller",
    Jumper: "enemy_jumper",
    Shooter: "enemy_shooter",
    Chaser: "enemy_chaser",
    "Enemy Projectile": "enemy_projectile",
  };

  const LEGEND_ICON_SVGS = {
    generic:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><rect x="5" y="7" width="54" height="18" rx="5" fill="#8aa0b8"/></svg>',
    platform_static:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><rect x="6" y="10" width="52" height="12" rx="4" fill="#79cc87"/><rect x="6" y="19" width="52" height="3" rx="2" fill="#5aa26a"/></svg>',
    platform_moving:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><rect x="8" y="10" width="48" height="12" rx="4" fill="#70c8da"/><rect x="8" y="19" width="48" height="3" rx="2" fill="#4e96b3"/><path d="M4 16h6M54 16h6" stroke="#d8f7ff" stroke-width="2" stroke-linecap="round"/></svg>',
    platform_oneway:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><rect x="7" y="10" width="50" height="12" rx="4" fill="#a7d991"/><path d="M16 16l3-3 3 3M29 16l3-3 3 3M42 16l3-3 3 3" stroke="#f3ffe7" stroke-width="1.7" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    platform_crumbly:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><rect x="6" y="10" width="52" height="12" rx="4" fill="#f4d482"/><path d="M20 12l6 10M40 12l-6 10" stroke="#8f6a2b" stroke-width="2" stroke-linecap="round"/></svg>',
    platform_blink:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><rect x="8" y="10" width="48" height="12" rx="4" fill="#d9f2ff" fill-opacity="0.85"/><rect x="8" y="10" width="48" height="12" rx="4" stroke="#92bfd4" stroke-width="2" fill="none"/><circle cx="12" cy="8" r="2.2" fill="#fff8c8"/></svg>',
    surface_ice:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><rect x="7" y="11" width="50" height="10" rx="4" fill="#79cc87"/><rect x="10" y="11" width="44" height="4" rx="2" fill="#c5f4ff"/></svg>',
    surface_conveyor:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><rect x="7" y="10" width="50" height="12" rx="4" fill="#79cc87"/><path d="M14 16l4-2-4-2M24 16l4-2-4-2M34 16l4-2-4-2M44 16l4-2-4-2" stroke="#ecf8ff" stroke-width="1.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    assist_spring:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><rect x="17" y="14" width="30" height="8" rx="3" fill="#ffec92"/><path d="M20 12l4 4M26 12l4 4M32 12l4 4M38 12l4 4" stroke="#82602c" stroke-width="1.5" stroke-linecap="round"/></svg>',
    assist_bounce:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><rect x="16" y="14" width="32" height="8" rx="3" fill="#9bf6bc"/><path d="M20 18h22" stroke="#3d7f57" stroke-width="2" stroke-linecap="round"/><path d="M43 16l5 2-5 2" fill="#3d7f57"/></svg>',
    assist_launcher:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><rect x="15" y="13" width="34" height="10" rx="3" fill="#ffc68e"/><path d="M26 18l6-5 6 5" stroke="#975a3a" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    zone_wind:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><rect x="8" y="6" width="48" height="20" rx="4" fill="#7fd6ff" fill-opacity="0.22" stroke="#afe9ff" stroke-width="1.5"/><path d="M16 16h10M28 12l8 4-8 4M38 16h10" stroke="#bdf0ff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    zone_lowgrav:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><rect x="8" y="6" width="48" height="20" rx="4" fill="#aeece0" fill-opacity="0.22" stroke="#cdfaee" stroke-width="1.5"/><circle cx="22" cy="14" r="2.5" fill="#dafff7"/><circle cx="32" cy="18" r="2.2" fill="#dafff7"/><circle cx="42" cy="13" r="2.8" fill="#dafff7"/></svg>',
    traversal_wall:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><rect x="28" y="5" width="8" height="22" rx="3" fill="#85c0d2" fill-opacity="0.7" stroke="#c7f0ff" stroke-width="1.4"/><path d="M30 8l4 2M30 13l4 2M30 18l4 2M30 23l4 2" stroke="#e4f7ff" stroke-width="1"/></svg>',
    traversal_zipline:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><path d="M10 22L54 10" stroke="#e8f5ff" stroke-width="2.2" stroke-linecap="round"/><circle cx="33" cy="16" r="2.6" fill="#fff8be"/></svg>',
    checkpoint:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><circle cx="24" cy="16" r="8" fill="none" stroke="#ffe9a0" stroke-width="2"/><path d="M24 9v11M24 9l8 3-8 3" stroke="#ffd670" stroke-width="2" fill="#ffd670" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    start_line:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><rect x="6" y="15" width="52" height="3" rx="1.5" fill="#fff4b5"/><rect x="8" y="12" width="6" height="3" rx="1.2" fill="#ffc756"/><rect x="18" y="12" width="6" height="3" rx="1.2" fill="#ffc756"/><rect x="28" y="12" width="6" height="3" rx="1.2" fill="#ffc756"/><rect x="38" y="12" width="6" height="3" rx="1.2" fill="#ffc756"/><rect x="48" y="12" width="6" height="3" rx="1.2" fill="#ffc756"/></svg>',
    finish_line:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><rect x="6" y="15" width="52" height="3" rx="1.5" fill="#f8fafc"/><rect x="10" y="10" width="7" height="5" fill="#202a36"/><rect x="24" y="10" width="7" height="5" fill="#202a36"/><rect x="38" y="10" width="7" height="5" fill="#202a36"/><rect x="52" y="10" width="2" height="5" fill="#202a36"/><rect x="17" y="10" width="7" height="5" fill="#ffffff"/><rect x="31" y="10" width="7" height="5" fill="#ffffff"/><rect x="45" y="10" width="7" height="5" fill="#ffffff"/></svg>',
    countdown_barrier:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><rect x="6" y="14" width="52" height="4" rx="2" fill="#ffe875" fill-opacity="0.6"/><path d="M6 16h52" stroke="#fff3ba" stroke-width="1.7"/></svg>',
    hazard_saw:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><circle cx="32" cy="16" r="7" fill="#ff6e47"/><path d="M32 6l2 4 4-1-2 4 4 2-4 2 2 4-4-1-2 4-2-4-4 1 2-4-4-2 4-2-2-4 4 1z" fill="#ff8f72"/></svg>',
    hazard_laser:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><path d="M8 16h48" stroke="#ff4a4a" stroke-width="4" stroke-linecap="round"/><path d="M8 16h48" stroke="#ffdfdf" stroke-width="1.3" stroke-linecap="round"/></svg>',
    hazard_spike:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><rect x="14" y="10" width="36" height="12" rx="2" fill="#f06c5e"/><path d="M16 22l4-5 4 5M24 22l4-5 4 5M32 22l4-5 4 5M40 22l4-5 4 5" fill="#ffe1c6"/></svg>',
    hazard_firebar:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><circle cx="24" cy="16" r="3.2" fill="#ffd098"/><path d="M24 16h24" stroke="#ff9a5a" stroke-width="4.2" stroke-linecap="round"/><circle cx="34" cy="16" r="2.6" fill="#ff5f39"/><circle cx="44" cy="16" r="2.6" fill="#ff5f39"/></svg>',
    enemy_patroller:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><circle cx="32" cy="16" r="8" fill="#ffa85f"/><circle cx="29" cy="13" r="1.8" fill="#fff"/></svg>',
    enemy_jumper:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><circle cx="32" cy="16" r="8" fill="#f579a2"/><path d="M24 22l-4 4M40 22l4 4" stroke="#ffd8e6" stroke-width="1.4" stroke-linecap="round"/></svg>',
    enemy_shooter:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><circle cx="30" cy="16" r="8" fill="#bfa4ff"/><circle cx="30" cy="16" r="12" fill="none" stroke="#ffd9d9" stroke-width="1.3" stroke-opacity="0.6"/><circle cx="27" cy="13" r="1.6" fill="#fff"/></svg>',
    enemy_chaser:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><circle cx="32" cy="16" r="8" fill="#ff7f63"/><path d="M24 16h-8M40 16h8" stroke="#ffd4ca" stroke-width="1.6" stroke-linecap="round"/></svg>',
    enemy_projectile:
      '<svg viewBox="0 0 64 32" aria-hidden="true"><circle cx="32" cy="16" r="5.5" fill="#ffd2d2"/><circle cx="32" cy="16" r="7.8" fill="none" stroke="#ff6c6c" stroke-width="1.4"/></svg>',
  };

  // 36-colour character palette — six hue bands × six saturation/lightness
  // steps. All values are available to every player; the tier system
  // never gated these meaningfully, just controlled the quota cap.
  // Order is meaningful: rows of six render as a 6×6 grid in the lobby's
  // Customize panel. The eight values from the previous tiered palette
  // (#ffd65a, #7ff4c6, #8fd8ff, #ff9fc9, #d4a8ff, #ffb37a, #b8ff8e,
  // #ffea89) are all retained so existing players keep their colour.
  const CHARACTER_COLORS = [
    // Row 1 — reds & pinks
    "#ff6b6b", "#ff8a80", "#ff9fc9", "#ffc1d6", "#c8385a", "#a02538",
    // Row 2 — oranges & yellows
    "#ff9244", "#ffb37a", "#ffd65a", "#ffea89", "#e8a838", "#b87410",
    // Row 3 — greens
    "#a8ee5a", "#b8ff8e", "#5cd97a", "#3aa55c", "#7fcb8e", "#2f6f47",
    // Row 4 — teals & blues
    "#7ff4c6", "#7be0d6", "#8fd8ff", "#5fb3e8", "#3a7fc4", "#1f4d8f",
    // Row 5 — purples
    "#d4a8ff", "#b388ff", "#9c6cf0", "#7045c4", "#e6c7ff", "#5a2c9f",
    // Row 6 — warm neutrals & special
    "#f3f0e9", "#d6c9b3", "#9b8a78", "#5a4c40", "#8b5a2c", "#2e2c2a",
  ];

  // Compatibility shim: anything that used to read CHARACTER_PALETTES
  // now sees the same 36-colour list regardless of tier. Lets existing
  // tier-aware lookups (saved profiles, defensive normalize calls) keep
  // working without rewriting every consumer.
  const CHARACTER_PALETTES = {
    standard: CHARACTER_COLORS,
    premium: CHARACTER_COLORS,
  };

  const TUNING_CONTROL_LOOKUP = new Map(
    TUNING_CONTROL_SECTIONS.flatMap((section) => section.controls.map((control) => [control.path, control]))
  );

  const input = {
    left: false,
    right: false,
    down: false,
    jumpHeld: false,
    jumpPressed: false,
    jumpReleased: false,
    dashPressed: false,
    downPressed: false,
  };

  // Daily-mode fairness: the playfield must be the same width for everyone
  // so two players on the same seed get the same level. WORLD_WIDTH is the
  // canonical horizontal world size in game units. The canvas is scaled and
  // letterboxed to fit the actual browser window, but gameplay coordinates
  // (platforms, player.x clamps, level generation bounds) always use this.
  const WORLD_WIDTH = 720;

  let viewportWidth = WORLD_WIDTH;
  let viewportHeight = window.innerHeight;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);

  // Display-vs-world scale, recomputed in resize(). Used by draw() to paint
  // black letterbox bars outside the world column.
  let _renderScale = 1;
  let _renderOffsetX = 0;
  let _displayWidth = window.innerWidth;
  let _displayHeight = window.innerHeight;

  const player = {
    x: 0,
    y: 0,
    w: PLAYER_WIDTH,
    h: PLAYER_HEIGHT,
    vx: 0,
    vy: 0,
    onGround: false,
    groundPlatformId: null,
    coyote: 0,
    jumpBuffer: 0,
    invuln: 0,
    facing: 1,
    landSquash: 0,
    dropThroughTimer: 0,
    dashTimer: 0,
    dashDirX: 1,
    dashDirY: 0,
    dashCharges: 1,
    dashCooldown: 0,
    doubleJumpUsed: false,
    wallSlide: false,
    wallDir: 0,
    groundPound: false,
    ledgeGrab: {
      active: false,
      platformId: null,
      side: 0,
      timer: 0,
    },
    ziplineId: null,
    zipT: 0,
    zipDir: 1,
  };

  const checkpoint = {
    x: 0,
    y: 0,
    platformId: null,
    offsetX: 0,
  };

  let checkpointPulse = 0;

  let platforms = [];
  let hazards = [];
  let assists = [];
  let zones = [];
  let stickyWalls = [];
  let ziplines = [];
  let enemies = [];
  let projectiles = [];

  let nextPlatformId = 1;
  let nextAssistId = 1;
  let nextZoneId = 1;
  let nextWallId = 1;
  let nextZiplineId = 1;
  let nextEnemyId = 1;
  let nextProjectileId = 1;
  let nextHazardId = 1;

  let highestGeneratedY = 0;
  let lastSpawnX = 0;
  let lastBranchSpawnX = null;
  let rowsSinceBranchPath = 0;
  let routeChallengeHeat = 0;
  // When true, the world was hydrated from a server-provided snapshot — all
  // streaming generation and altitude-based pruning must be skipped because
  // the level is already fully present and immutable.
  let worldFromSnapshot = false;
  // Spawn coords pinned at world-creation time so F8 captures them as they
  // were when the run started, not wherever the player happens to be when
  // the dev presses F8 (e.g. at the finish line — that would teleport
  // everyone to the summit on snapshot load).
  let worldSpawn = null;
  let cameraY = -400;
  let cameraShake = 0;
  let gameState = "ready";
  let runModeCode = ecosystem?.getSelectedModeCode?.() ?? "ranked";
  let runStartInProgress = false;
  let activeRunSession = null;
  let elapsedTime = 0;
  let lives = MAX_LIVES;
  let currentHeight = 0;
  let peakHeight = 0;
  let runDeaths = 0;
  let activeRunBlemished = false;
  let activeRunBlemishReason = "";
  let runElapsed = 0;
  let worldTime = 0;
  let countdownElapsed = 0;
  let countdownLockY = -Infinity;
  let startLineY = -Infinity;
  let raceTimerStarted = false;
  let celebrationActive = false;
  let celebrationTimer = 0;
  let celebrationSpawnTimer = 0;
  let fireworksRockets = [];
  let fireworksParticles = [];
  let fireworksFlashes = [];
  let summitBannerVisible = false;
  let summitBannerStats = "";
  let hitstopTimer = 0;
  let accumulator = 0;
  let lastFrameTime = performance.now();
  let gameplayRandom = Math.random;

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function deepClone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function deepMerge(base, override) {
    if (Array.isArray(base)) {
      return Array.isArray(override) ? override.slice() : base.slice();
    }
    if (base && typeof base === "object") {
      const merged = { ...base };
      if (!override || typeof override !== "object") {
        return merged;
      }
      for (const key of Object.keys(merged)) {
        merged[key] = deepMerge(merged[key], override[key]);
      }
      for (const key of Object.keys(override)) {
        if (!(key in merged)) {
          merged[key] = override[key];
        }
      }
      return merged;
    }
    return override === undefined ? base : override;
  }

  function getByPath(object, path) {
    return path.split(".").reduce((result, key) => result?.[key], object);
  }

  function setByPath(object, path, value) {
    const keys = path.split(".");
    let target = object;
    for (let i = 0; i < keys.length - 1; i += 1) {
      const key = keys[i];
      if (!target[key] || typeof target[key] !== "object") {
        target[key] = {};
      }
      target = target[key];
    }
    target[keys[keys.length - 1]] = value;
  }

  function sanitizeTuning(candidate) {
    return deepMerge(deepClone(DEFAULT_TUNING), candidate);
  }

  function loadTuningProfiles() {
    try {
      const raw = localStorage.getItem(TUNING_PROFILES_STORAGE_KEY);
      if (!raw) {
        return {};
      }
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") {
        return {};
      }

      const profiles = {};
      for (const [name, config] of Object.entries(parsed)) {
        if (typeof name !== "string" || !name.trim()) {
          continue;
        }
        profiles[name] = sanitizeTuning(config);
      }
      return profiles;
    } catch {
      return {};
    }
  }

  function loadDefaultProfileName() {
    const name = localStorage.getItem(TUNING_DEFAULT_PROFILE_KEY);
    return typeof name === "string" && name.trim() ? name : null;
  }

  function loadTuning(profiles, defaultProfileName) {
    if (defaultProfileName && profiles[defaultProfileName]) {
      return sanitizeTuning(profiles[defaultProfileName]);
    }

    try {
      const raw = localStorage.getItem(TUNING_STORAGE_KEY);
      if (raw) {
        return sanitizeTuning(JSON.parse(raw));
      }
    } catch {}
    return deepClone(DEFAULT_TUNING);
  }

  let tuningProfiles = loadTuningProfiles();
  let defaultProfileName = loadDefaultProfileName();
  if (defaultProfileName && !tuningProfiles[defaultProfileName]) {
    defaultProfileName = null;
  }
  let tuning = loadTuning(tuningProfiles, defaultProfileName);
  let tunerStatus = "";
  let tunerStatusLevel = "info";

  function saveTuning() {
    localStorage.setItem(TUNING_STORAGE_KEY, JSON.stringify(tuning));
  }

  function saveTuningProfiles() {
    localStorage.setItem(TUNING_PROFILES_STORAGE_KEY, JSON.stringify(tuningProfiles));
  }

  function saveDefaultProfileName() {
    if (defaultProfileName) {
      localStorage.setItem(TUNING_DEFAULT_PROFILE_KEY, defaultProfileName);
    } else {
      localStorage.removeItem(TUNING_DEFAULT_PROFILE_KEY);
    }
  }

  function setTunerStatus(message, level = "info") {
    tunerStatus = message;
    tunerStatusLevel = level;
  }

  function applyTuningConfig(nextConfig) {
    tuning = sanitizeTuning(nextConfig);
    saveTuning();
  }

  function profileNames() {
    return Object.keys(tuningProfiles).sort((a, b) => a.localeCompare(b));
  }

  function saveCurrentAsProfile(name) {
    const trimmed = String(name ?? "").trim();
    if (!trimmed) {
      setTunerStatus("Profile name is required.", "error");
      return false;
    }
    tuningProfiles[trimmed] = deepClone(tuning);
    saveTuningProfiles();
    setTunerStatus(`Saved profile "${trimmed}".`);
    return true;
  }

  function loadProfile(name) {
    const trimmed = String(name ?? "").trim();
    if (!trimmed || !tuningProfiles[trimmed]) {
      setTunerStatus("Select a saved profile first.", "error");
      return false;
    }
    applyTuningConfig(tuningProfiles[trimmed]);
    setTunerStatus(`Loaded profile "${trimmed}".`);
    return true;
  }

  function deleteProfile(name) {
    const trimmed = String(name ?? "").trim();
    if (!trimmed || !tuningProfiles[trimmed]) {
      setTunerStatus("Select a saved profile first.", "error");
      return false;
    }
    delete tuningProfiles[trimmed];
    if (defaultProfileName === trimmed) {
      defaultProfileName = null;
      saveDefaultProfileName();
    }
    saveTuningProfiles();
    setTunerStatus(`Deleted profile "${trimmed}".`);
    return true;
  }

  function renameProfile(oldName, newName) {
    const trimmedOld = String(oldName ?? "").trim();
    const trimmedNew = String(newName ?? "").trim();
    if (!trimmedOld || !tuningProfiles[trimmedOld]) {
      setTunerStatus("Profile to rename not found.", "error");
      return false;
    }
    if (!trimmedNew) {
      setTunerStatus("New name is required.", "error");
      return false;
    }
    if (trimmedNew === trimmedOld) {
      return true; // no-op rename, silent success
    }
    if (tuningProfiles[trimmedNew]) {
      setTunerStatus(`A profile called "${trimmedNew}" already exists.`, "error");
      return false;
    }
    tuningProfiles[trimmedNew] = tuningProfiles[trimmedOld];
    delete tuningProfiles[trimmedOld];
    if (defaultProfileName === trimmedOld) {
      defaultProfileName = trimmedNew;
      saveDefaultProfileName();
    }
    saveTuningProfiles();
    setTunerStatus(`Renamed "${trimmedOld}" to "${trimmedNew}".`);
    return true;
  }

  function setDefaultProfile(nameOrNull) {
    if (!nameOrNull) {
      defaultProfileName = null;
      saveDefaultProfileName();
      setTunerStatus("Cleared startup default profile.");
      return true;
    }
    const trimmed = String(nameOrNull).trim();
    if (!trimmed || !tuningProfiles[trimmed]) {
      setTunerStatus("Cannot set default; profile not found.", "error");
      return false;
    }
    defaultProfileName = trimmed;
    saveDefaultProfileName();
    setTunerStatus(`Startup default set to "${trimmed}".`);
    return true;
  }

  function createDefaultPlayerProfile() {
    return {
      accountTier: "standard",
      developerMode: false,
      character: {
        name: "Climber",
        color: CHARACTER_PALETTES.standard[0],
      },
      dailyAttempts: {},
      security: {
        lastSeenMs: Date.now(),
        clockRollbackFlags: 0,
      },
      progression: {
        currentStreak: 0,
        bestStreak: 0,
        lastQualifiedDay: null,
        streakDeathsThreshold: STREAK_MAX_DEATHS,
        streakTargetDays: STREAK_TARGET_DAYS,
        statuses: [],
        bestSummitTimeSecClean: null,
        bestSummitTimeSecAny: null,
        bestFailedHeightPxAny: 0,
        bestFailedHeightPxByLevel: {},
      },
    };
  }

  function normalizeAccountTier(value) {
    return value === "premium" ? "premium" : "standard";
  }

  function normalizeCharacterColor(tier, color) {
    const palette = CHARACTER_PALETTES[tier] ?? CHARACTER_PALETTES.standard;
    if (palette.includes(color)) {
      return color;
    }
    return palette[0];
  }

  function sanitizeDailyAttemptsMap(rawMap) {
    if (!rawMap || typeof rawMap !== "object") {
      return {};
    }

    const normalized = {};
    const validKeys = Object.keys(rawMap)
      .filter((key) => /^\d{4}-\d{2}-\d{2}$/.test(key))
      .sort();
    const keepFrom = Math.max(0, validKeys.length - DAILY_ATTEMPT_HISTORY_DAYS);

    for (let i = keepFrom; i < validKeys.length; i += 1) {
      const key = validKeys[i];
      const value = Math.floor(Number(rawMap[key]));
      if (Number.isFinite(value) && value > 0) {
        normalized[key] = value;
      }
    }

    return normalized;
  }

  function normalizePlayerProfile(candidate) {
    const fallback = createDefaultPlayerProfile();
    const merged = deepMerge(fallback, candidate);
    merged.accountTier = normalizeAccountTier(merged.accountTier);
    merged.developerMode = Boolean(merged.developerMode);
    merged.character = merged.character && typeof merged.character === "object" ? merged.character : fallback.character;
    merged.character.name = String(merged.character.name ?? fallback.character.name).trim().slice(0, 24) || fallback.character.name;
    merged.character.color = normalizeCharacterColor(merged.accountTier, merged.character.color);
    merged.dailyAttempts = sanitizeDailyAttemptsMap(merged.dailyAttempts);
    if (!merged.security || typeof merged.security !== "object") {
      merged.security = { ...fallback.security };
    }
    merged.security.lastSeenMs = Number.isFinite(merged.security.lastSeenMs) ? merged.security.lastSeenMs : Date.now();
    merged.security.clockRollbackFlags = Number.isFinite(merged.security.clockRollbackFlags) ? merged.security.clockRollbackFlags : 0;
    if (!merged.progression || typeof merged.progression !== "object") {
      merged.progression = { ...fallback.progression };
    }
    merged.progression.currentStreak = Number.isFinite(merged.progression.currentStreak) ? merged.progression.currentStreak : 0;
    merged.progression.bestStreak = Number.isFinite(merged.progression.bestStreak) ? merged.progression.bestStreak : 0;
    merged.progression.lastQualifiedDay = merged.progression.lastQualifiedDay ?? null;
    merged.progression.streakDeathsThreshold = Number.isFinite(merged.progression.streakDeathsThreshold)
      ? merged.progression.streakDeathsThreshold
      : STREAK_MAX_DEATHS;
    merged.progression.streakTargetDays = Number.isFinite(merged.progression.streakTargetDays)
      ? merged.progression.streakTargetDays
      : STREAK_TARGET_DAYS;
    if (!Array.isArray(merged.progression.statuses)) {
      merged.progression.statuses = [];
    }
    merged.progression.bestSummitTimeSecClean = Number.isFinite(merged.progression.bestSummitTimeSecClean)
      ? merged.progression.bestSummitTimeSecClean
      : null;
    merged.progression.bestSummitTimeSecAny = Number.isFinite(merged.progression.bestSummitTimeSecAny)
      ? merged.progression.bestSummitTimeSecAny
      : null;
    merged.progression.bestFailedHeightPxAny = Number.isFinite(merged.progression.bestFailedHeightPxAny)
      ? Math.max(0, merged.progression.bestFailedHeightPxAny)
      : 0;
    if (!merged.progression.bestFailedHeightPxByLevel || typeof merged.progression.bestFailedHeightPxByLevel !== "object") {
      merged.progression.bestFailedHeightPxByLevel = {};
    }
    for (const key of Object.keys(merged.progression.bestFailedHeightPxByLevel)) {
      const value = merged.progression.bestFailedHeightPxByLevel[key];
      if (!Number.isFinite(value) || value < 0) {
        delete merged.progression.bestFailedHeightPxByLevel[key];
      } else {
        merged.progression.bestFailedHeightPxByLevel[key] = Math.round(value);
      }
    }
    return merged;
  }

  function loadPlayerProfile() {
    try {
      const raw = localStorage.getItem(PLAYER_PROFILE_STORAGE_KEY);
      if (!raw) {
        return createDefaultPlayerProfile();
      }
      return normalizePlayerProfile(JSON.parse(raw));
    } catch {
      return createDefaultPlayerProfile();
    }
  }

  let playerProfile = loadPlayerProfile();

  function savePlayerProfile() {
    playerProfile = normalizePlayerProfile(playerProfile);
    localStorage.setItem(PLAYER_PROFILE_STORAGE_KEY, JSON.stringify(playerProfile));
  }

  function todayKeyUtc() {
    // Name kept for historical reasons (call sites are everywhere).
    // Now resolves "today" in the server-configured daily-rollover TZ
    // (default America/Los_Angeles) so the streak / quota / lock-target
    // day-key matches the server's day boundary instead of UTC.
    const eco = window.SkySprintEcosystem;
    if (eco && typeof eco.getTodayInDailyTz === "function") {
      try { return eco.getTodayInDailyTz(); } catch { /* fall through */ }
    }
    return new Date().toISOString().slice(0, 10);
  }

  function previousDayKey(dayKeyValue) {
    // Subtract one day from a YYYY-MM-DD string. The arithmetic is
    // calendar arithmetic — done via UTC so we don't accidentally
    // shift by a DST hour and round across the boundary.
    const date = new Date(`${dayKeyValue}T00:00:00.000Z`);
    date.setUTCDate(date.getUTCDate() - 1);
    return date.toISOString().slice(0, 10);
  }

  function summitGoalPx() {
    return Math.round(Math.max(120, getTuning("rules.summitGoalMeters", DEFAULT_SUMMIT_GOAL_METERS)) * 10);
  }

  function finishLineY() {
    return -summitGoalPx();
  }

  function startLineHeightPx() {
    if (!Number.isFinite(startLineY)) {
      return 0;
    }
    return Math.max(0, -startLineY);
  }

  function randomVisual(min, max) {
    return min + Math.random() * (max - min);
  }

  function fireworkColor() {
    const colors = ["#ffd166", "#ff6b8a", "#7ff4c6", "#8fd8ff", "#f6b4ff", "#ffb37a"];
    return colors[Math.floor(Math.random() * colors.length)];
  }

  function spawnFireworkBurst(x, y, burstScale = 1, forcedColor = null) {
    const color = forcedColor ?? fireworkColor();
    const particleCount = Math.round(randomVisual(24, 42) * burstScale);
    for (let i = 0; i < particleCount; i += 1) {
      const angle = randomVisual(0, Math.PI * 2);
      const speed = randomVisual(120, 420) * burstScale;
      const maxLife = randomVisual(0.72, 1.1);
      fireworksParticles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        life: maxLife,
        maxLife,
        size: randomVisual(1.4, 3.2),
        color,
      });
    }

    fireworksFlashes.push({
      x,
      y,
      radius: randomVisual(36, 64) * burstScale,
      life: 0.24,
      maxLife: 0.24,
      color,
    });
  }

  function launchFireworkRocket() {
    fireworksRockets.push({
      x: randomVisual(viewportWidth * 0.14, viewportWidth * 0.86),
      y: viewportHeight + randomVisual(14, 88),
      vx: randomVisual(-22, 22),
      vy: randomVisual(-540, -430),
      explodeY: randomVisual(viewportHeight * 0.14, viewportHeight * 0.48),
      color: fireworkColor(),
      trail: [],
    });
  }

  function startSummitCelebration() {
    celebrationActive = true;
    celebrationTimer = CELEBRATION_DURATION_SECONDS;
    celebrationSpawnTimer = 0;
    fireworksRockets = [];
    fireworksParticles = [];
    fireworksFlashes = [];

    // Reduce-motion accessibility setting: skip the camera shake and the
    // initial firework bursts. The celebration banner + post-run panel
    // still appear so the player knows they summited.
    if (_playerSettings && _playerSettings.reduceMotion) {
      celebrationActive = false;
      celebrationTimer = 0;
      return;
    }

    cameraShake = Math.min(18, cameraShake + 10);
    spawnFireworkBurst(viewportWidth * 0.34, viewportHeight * 0.36, 1.1);
    spawnFireworkBurst(viewportWidth * 0.66, viewportHeight * 0.32, 1.1);
  }

  function stopCelebration() {
    celebrationActive = false;
    celebrationTimer = 0;
    celebrationSpawnTimer = 0;
    fireworksRockets = [];
    fireworksParticles = [];
    fireworksFlashes = [];
  }

  function setSummitBanner(statsText) {
    summitBannerVisible = true;
    summitBannerStats = String(statsText ?? "").trim();
  }

  function clearSummitBanner() {
    summitBannerVisible = false;
    summitBannerStats = "";
  }

  function wrappedTextLines(text, maxWidth) {
    const words = String(text ?? "")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (words.length === 0) {
      return [];
    }
    const lines = [];
    let line = words[0];
    for (let i = 1; i < words.length; i += 1) {
      const next = `${line} ${words[i]}`;
      if (ctx.measureText(next).width <= maxWidth) {
        line = next;
      } else {
        lines.push(line);
        line = words[i];
      }
    }
    lines.push(line);
    return lines;
  }

  function updateCelebration(dt) {
    if (!celebrationActive && fireworksRockets.length === 0 && fireworksParticles.length === 0 && fireworksFlashes.length === 0) {
      return;
    }

    if (celebrationActive) {
      celebrationTimer = Math.max(0, celebrationTimer - dt);
      celebrationSpawnTimer -= dt;
      if (celebrationSpawnTimer <= 0 && celebrationTimer > 0) {
        launchFireworkRocket();
        celebrationSpawnTimer = randomVisual(0.2, 0.42);
      }
      if (celebrationTimer <= 0) {
        celebrationActive = false;
      }
    }

    for (let i = fireworksRockets.length - 1; i >= 0; i -= 1) {
      const rocket = fireworksRockets[i];
      rocket.vy += 220 * dt;
      rocket.x += rocket.vx * dt;
      rocket.y += rocket.vy * dt;
      rocket.trail.push({
        x: rocket.x,
        y: rocket.y,
        life: 0.24,
        maxLife: 0.24,
      });
      if (rocket.trail.length > 12) {
        rocket.trail.shift();
      }
      for (let t = rocket.trail.length - 1; t >= 0; t -= 1) {
        rocket.trail[t].life -= dt;
        if (rocket.trail[t].life <= 0) {
          rocket.trail.splice(t, 1);
        }
      }

      if (rocket.y <= rocket.explodeY || rocket.vy >= -30) {
        spawnFireworkBurst(rocket.x, rocket.y, randomVisual(0.9, 1.3), rocket.color);
        fireworksRockets.splice(i, 1);
      }
    }

    for (let i = fireworksParticles.length - 1; i >= 0; i -= 1) {
      const particle = fireworksParticles[i];
      particle.vx *= Math.max(0, 1 - dt * 0.56);
      particle.vy += 280 * dt;
      particle.x += particle.vx * dt;
      particle.y += particle.vy * dt;
      particle.life -= dt;
      if (particle.life <= 0) {
        fireworksParticles.splice(i, 1);
      }
    }

    for (let i = fireworksFlashes.length - 1; i >= 0; i -= 1) {
      fireworksFlashes[i].life -= dt;
      if (fireworksFlashes[i].life <= 0) {
        fireworksFlashes.splice(i, 1);
      }
    }
  }

  function levelRecordKey(modeCode = runModeCode) {
    const goal = summitGoalPx();
    const start = startLineHeightPx();
    if (modeCode === "daily" && ecosystem?.getDailyChallengeSeed) {
      return `${modeCode}|seed:${ecosystem.getDailyChallengeSeed()}|goal:${goal}|start:${Math.round(start)}`;
    }
    return `${modeCode}|goal:${goal}|start:${Math.round(start)}`;
  }

  function bestFailedHeightForLevel(modeCode = runModeCode) {
    const key = levelRecordKey(modeCode);
    const value = playerProfile.progression?.bestFailedHeightPxByLevel?.[key];
    return Number.isFinite(value) ? Math.max(0, value) : 0;
  }

  function updateFailedHeightRecord(peakHeightPx, modeCode = runModeCode) {
    const p = playerProfile.progression;
    if (!p.bestFailedHeightPxByLevel || typeof p.bestFailedHeightPxByLevel !== "object") {
      p.bestFailedHeightPxByLevel = {};
    }
    const key = levelRecordKey(modeCode);
    const previous = Math.max(0, Number(p.bestFailedHeightPxByLevel[key] ?? 0));
    const record = Math.max(previous, Math.max(0, Math.round(peakHeightPx)));
    p.bestFailedHeightPxByLevel[key] = record;
    p.bestFailedHeightPxAny = Math.max(Math.max(0, Number(p.bestFailedHeightPxAny ?? 0)), record);
    savePlayerProfile();
    return {
      key,
      previous,
      record,
      isNewRecord: record > previous,
    };
  }

  function dailyAttemptLimitForTier(tier) {
    return tier === "premium" ? DAILY_PREMIUM_ATTEMPTS : DAILY_STANDARD_ATTEMPTS;
  }

  function dailyAttemptsUsed(day = todayKeyUtc()) {
    const value = Math.floor(Number(playerProfile.dailyAttempts?.[day] ?? 0));
    return Number.isFinite(value) ? Math.max(0, value) : 0;
  }

  function consumeDailyAttempt(day = todayKeyUtc()) {
    const used = dailyAttemptsUsed(day);
    playerProfile.dailyAttempts[day] = used + 1;
    playerProfile.dailyAttempts = sanitizeDailyAttemptsMap(playerProfile.dailyAttempts);
    savePlayerProfile();
  }

  function refundDailyAttempt(day = todayKeyUtc()) {
    const used = dailyAttemptsUsed(day);
    if (used <= 0) {
      return;
    }
    if (used <= 1) {
      delete playerProfile.dailyAttempts[day];
    } else {
      playerProfile.dailyAttempts[day] = used - 1;
    }
    playerProfile.dailyAttempts = sanitizeDailyAttemptsMap(playerProfile.dailyAttempts);
    savePlayerProfile();
  }

  function formatTimeUntilDailyResetUtc() {
    // Name kept for historical reasons. Now counts down to midnight in
    // the server-configured daily-rollover TZ (default
    // America/Los_Angeles), matching the actual reset moment players
    // experience on the leaderboard / quota / daily seed.
    const tz = (window.SkySprintEcosystem?.getDailyTz?.() || "America/Los_Angeles");
    const now = new Date();
    let nextReset;
    try {
      // Compute "tomorrow's date string" in the configured TZ, then
      // parse 'midnight in that TZ' back into a Date instant via the
      // browser's TZ-aware Date constructor by way of an ISO string
      // with no offset (treated as local) — instead, use a manual
      // offset-detection trick: build a Date for midnight-in-TZ by
      // formatting and re-parsing with the long offset.
      const todayLocal = new Intl.DateTimeFormat("en-CA", {
        timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
      }).format(now);
      // Tomorrow's date string in the TZ:
      const [y, m, d] = todayLocal.split("-").map((s) => parseInt(s, 10));
      const tomorrow = new Date(Date.UTC(y, m - 1, d + 1, 12, 0, 0));
      const tomorrowLocal = new Intl.DateTimeFormat("en-CA", {
        timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
      }).format(tomorrow);
      // Find UTC instant corresponding to midnight-in-TZ tomorrow by
      // bisecting on the formatted date label. Cheap fixed-iteration
      // search (binary across a 36-hour window covers any DST edge).
      let lo = tomorrow.getTime() - 18 * 3600 * 1000;
      let hi = tomorrow.getTime() + 18 * 3600 * 1000;
      for (let i = 0; i < 32; i += 1) {
        const mid = (lo + hi) / 2;
        const label = new Intl.DateTimeFormat("en-CA", {
          timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
        }).format(new Date(mid));
        if (label < tomorrowLocal) lo = mid; else hi = mid;
      }
      nextReset = new Date(hi);
    } catch {
      // Fall back to UTC midnight if Intl is misbehaving.
      nextReset = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
    }
    const minutesLeft = Math.max(0, Math.ceil((nextReset.getTime() - now.getTime()) / 60000));
    const hours = Math.floor(minutesLeft / 60);
    const minutes = minutesLeft % 60;
    return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  }

  function detectClockRollback() {
    const nowMs = Date.now();
    const lastSeen = Number(playerProfile.security?.lastSeenMs ?? nowMs);
    const rollback = nowMs + 5 * 60 * 1000 < lastSeen;
    playerProfile.security.lastSeenMs = Math.max(nowMs, lastSeen);
    if (rollback) {
      playerProfile.security.clockRollbackFlags = (playerProfile.security.clockRollbackFlags ?? 0) + 1;
    }
    savePlayerProfile();
    return rollback;
  }

  function evaluateRunAccess(modeCode) {
    let allowed = true;
    let message = "";
    let blemished = false;
    let blemishReasons = [];
    const day = todayKeyUtc();

    const clockRollbackDetected = detectClockRollback();
    if (clockRollbackDetected) {
      blemished = true;
      blemishReasons.push("clock_rollback_detected");
    }

    if (playerProfile.developerMode) {
      blemished = true;
      blemishReasons.push("developer_mode");
    }

    if (modeCode === "daily") {
      const used = dailyAttemptsUsed(day);
      const limit = dailyAttemptLimitForTier(playerProfile.accountTier);
      if (used >= limit) {
        allowed = false;
        message = `Daily attempts used (${used}/${limit}). Try again tomorrow or switch mode.`;
      } else if (playerProfile.accountTier === "premium" && used + 1 > DAILY_STANDARD_ATTEMPTS) {
        blemished = true;
        blemishReasons.push("premium_extra_attempt");
      }
    }

    return {
      allowed,
      message,
      blemished,
      blemishReason: blemishReasons.join(", "),
    };
  }

  function updateSummitProgression({ elapsedSeconds, runDeaths, blemished }) {
    const p = playerProfile.progression;
    p.bestSummitTimeSecAny = p.bestSummitTimeSecAny === null ? elapsedSeconds : Math.min(p.bestSummitTimeSecAny, elapsedSeconds);
    if (!blemished) {
      p.bestSummitTimeSecClean = p.bestSummitTimeSecClean === null ? elapsedSeconds : Math.min(p.bestSummitTimeSecClean, elapsedSeconds);
    }

    const day = todayKeyUtc();
    const qualifies = runDeaths <= p.streakDeathsThreshold && !blemished;
    if (qualifies) {
      if (p.lastQualifiedDay === previousDayKey(day)) {
        p.currentStreak += 1;
      } else if (p.lastQualifiedDay !== day) {
        p.currentStreak = 1;
      }
      p.lastQualifiedDay = day;
      p.bestStreak = Math.max(p.bestStreak, p.currentStreak);
      if (p.currentStreak >= p.streakTargetDays && !p.statuses.includes("Steady Climber")) {
        p.statuses.push("Steady Climber");
      }
    } else if (p.lastQualifiedDay !== day) {
      p.currentStreak = 0;
    }
    savePlayerProfile();
  }

  // During daily runs we ignore localStorage tuning overrides entirely so
  // every player faces identical numbers (gap scale, hazard rates, hitboxes,
  // ...).  The dev tuner is still useful for offline practice; it just can't
  // affect rated runs.  The check is on runModeCode because it's the only
  // signal we have at the point getTuning is called from the gameplay code.
  function getTuning(path, fallback) {
    const source = runModeCode === "daily" ? DEFAULT_TUNING : tuning;
    const value = getByPath(source, path);
    return value === undefined ? fallback : value;
  }

  function setTuning(path, value) {
    if (runModeCode === "daily") {
      setTunerStatus("Tuning is locked during daily runs.", "warn");
      return;
    }
    setByPath(tuning, path, value);
    saveTuning();
  }

  function resetTuning() {
    tuning = deepClone(DEFAULT_TUNING);
    saveTuning();
    setTunerStatus("Reset to built-in defaults.");
  }

  function spawnChance(base, multiplier = 1) {
    const globalMult = getTuning("global.spawnRateMultiplier", 1);
    return clamp(base * globalMult * multiplier, 0, 0.95);
  }

  function sizeScale() {
    return getTuning("global.objectSizeScale", 1);
  }

  function speedScale() {
    return getTuning("global.objectSpeedScale", 1);
  }

  function maxLivesForRun() {
    return Math.round(clamp(getTuning("rules.maxLives", MAX_LIVES), 1, 999));
  }

  function rand() {
    return gameplayRandom();
  }

  // Runtime entity behavior (jumper hops, shooter projectile speed, etc.)
  // must NOT consume the seeded gameplayRandom stream — levels are streamed
  // lazily as the player climbs, so any per-frame draw shifts the PRNG and
  // every subsequent platform/hazard placement diverges. Two players on the
  // same daily seed would see identical starts and different summits.
  // Behavior randomness is intentionally non-deterministic and stays on
  // Math.random regardless of mode.
  function behaviorRandomRange(min, max) {
    return Math.random() * (max - min) + min;
  }

  function hashSeed(value) {
    const text = String(value ?? "0");
    let hash = 2166136261;
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }

  function createSeededRandom(seed) {
    let state = (seed >>> 0) || 0x9e3779b9;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Dev-only: lets the admin cycle through alternate layouts of the same
  // daily seed (F7) when shopping for a level to lock. Each increment salts
  // the daily seed with a different suffix before hashing, producing a fresh
  // deterministic stream. Reset to 0 on every fresh run so ranked play gets
  // the canonical layout.
  let _devRerollOffset = 0;

  function configureRunRandom(modeCode) {
    runModeCode = modeCode;
    if (modeCode === "daily" && ecosystem?.getDailyChallengeSeed) {
      const seed = ecosystem.getDailyChallengeSeed();
      const salt = _devRerollOffset > 0 ? `:reroll:${_devRerollOffset}` : "";
      // Defence-in-depth: if the seed cache is empty (boot fetch hadn't
      // landed before the user mashed Start Run, or the user is offline)
      // fall back to today's UTC date string instead of letting hashSeed
      // collapse a null seed into a single hard-coded value. Date string
      // is still deterministic-per-day so two players hitting this path
      // see the same level, just one that doesn't match the canonical
      // server-generated seed_value.
      const effectiveSeed =
        typeof seed === "string" && seed.length > 0 ? seed : `date:${todayKeyUtc()}`;
      if (effectiveSeed !== seed) {
        console.warn(
          "[level] daily seed cache was empty; falling back to date-based " +
            "seed. Refresh after login to pick up the canonical seed.",
        );
      }
      gameplayRandom = createSeededRandom(hashSeed(`${effectiveSeed}${salt}`));
      return;
    }
    gameplayRandom = Math.random;
  }

  function randomRange(min, max) {
    return rand() * (max - min) + min;
  }

  function smoothstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function pxToMeters(px) {
    return Math.floor(px / 10);
  }

  function formatSeconds(seconds) {
    return `${seconds.toFixed(1)}s`;
  }

  function formatHeight(px) {
    return `${pxToMeters(px)} m`;
  }

  function darkenHex(hex, factor = 0.78) {
    const clean = String(hex ?? "").replace("#", "");
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
      return "#e6b941";
    }
    const r = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(0, 2), 16) * factor)));
    const g = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(2, 4), 16) * factor)));
    const b = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(4, 6), 16) * factor)));
    return `rgb(${r} ${g} ${b})`;
  }

  function hexToRgb(hex) {
    const clean = String(hex ?? "").replace("#", "");
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
      return { r: 255, g: 255, b: 255 };
    }
    return {
      r: parseInt(clean.slice(0, 2), 16),
      g: parseInt(clean.slice(2, 4), 16),
      b: parseInt(clean.slice(4, 6), 16),
    };
  }

  function rgbaHex(hex, alpha = 1) {
    const { r, g, b } = hexToRgb(hex);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function mixHex(a, b, t) {
    const from = hexToRgb(a);
    const to = hexToRgb(b);
    return `rgb(${Math.round(lerp(from.r, to.r, t))} ${Math.round(lerp(from.g, to.g, t))} ${Math.round(lerp(from.b, to.b, t))})`;
  }

  const WORLD_THEME = {
    skyTopLow: "#2b6a84",
    skyTopHigh: "#123553",
    skyBottomLow: "#0a2945",
    skyBottomHigh: "#071624",
    mist: "#9fd6db",
    mint: "#8bdc9f",
    mintDeep: "#4e9f73",
    mintSoft: "#bcefc2",
    aqua: "#86d4e0",
    aquaDeep: "#4f8fa2",
    aquaSoft: "#dff9ff",
    gold: "#f4ca6d",
    goldDeep: "#c49132",
    cream: "#f8f2d4",
    coral: "#ff7a63",
    coralDeep: "#cb5649",
    rose: "#ff97a7",
    plum: "#a792e6",
    plumDeep: "#7058b7",
    slate: "#8ca6b4",
    slateDeep: "#526b79",
    ink: "#17324a",
    inkSoft: "#214763",
  };

  function biomeForAltitude(height) {
    if (height < BIOME_SHIFT_ZONE_ALTITUDE) {
      return 0;
    }
    if (height < BIOME_FRACTURE_ZONE_ALTITUDE) {
      return 1;
    }
    if (height < BIOME_HAZARD_RUN_ALTITUDE) {
      return 2;
    }
    return 3;
  }

  function climbProgressForAltitude(altitude) {
    const startHeight = startLineHeightPx();
    const goalHeight = summitGoalPx();
    const trackDistance = Math.max(1, goalHeight - startHeight);
    return clamp((altitude - startHeight) / trackDistance, 0, 1);
  }

  function difficultyCurveForAltitude(altitude) {
    const progress = climbProgressForAltitude(altitude);
    const eased = smoothstep(0, 1, progress);
    const transitionMid = smoothstep(0.25, 0.85, progress);
    const transitionLate = smoothstep(0.58, 1, progress);

    let phase = "warmup";
    if (progress >= 0.8) {
      phase = "climax";
    } else if (progress >= 0.5) {
      phase = "challenge";
    } else if (progress >= 0.2) {
      phase = "build";
    }

    return {
      phase,
      progress,
      eased,
      gapScale: lerp(0.84, 1.14, eased),
      widthScale: lerp(1.22, 0.8, eased),
      shiftScale: lerp(0.64, 1.08, eased),
      moveTempoScale: lerp(0.72, 1.16, eased),
      branchChance: clamp(0.96 - eased * 0.14, 0.8, 0.98),
      safeMovingBase: lerp(0.02, 0.2, eased),
      safeOnewayBase: smoothstep(0.24, 1, progress) * 0.17,
      riskMovingBase: lerp(0.12, 0.5, eased),
      riskOnewayBase: lerp(0.04, 0.28, eased),
      safeSurfaceBase: smoothstep(0.2, 1, progress) * 0.16,
      riskSurfaceBase: smoothstep(0.12, 1, progress) * 0.3,
      riskRouteBias: lerp(0.9, 0.64, transitionMid),
      safeRouteThreatShare: lerp(0.04, 0.3, transitionLate),
      telegraphScale: lerp(1.42, 0.84, eased),
      challengeBudget: progress < 0.2 ? 1 : progress < 0.5 ? 2 : progress < 0.8 ? 3 : 4,
      allowCrumble: progress >= 0.24,
      allowBlink: progress >= 0.45,
      allowBounce: progress >= 0.38,
      allowLauncher: progress >= 0.56,
      allowZones: progress >= 0.3,
      allowTraversal: progress >= 0.5,
      allowLasers: progress >= 0.54,
      allowFirebar: progress >= 0.82,
      allowJumpers: progress >= 0.52,
      allowShooters: progress >= 0.62,
      allowChasers: progress >= 0.84,
    };
  }

  // updateHud() runs at 120Hz from the fixed-step tick. Writing to textContent
  // / style.* triggers layout even when the string is identical, so we cache
  // the last value per element and skip writes that wouldn't change anything.
  const _hudLast = {
    timeLeft: null,
    livesLeft: null,
    currentHeight: null,
    progressFillWidth: null,
    recordMarkerDisplay: null,
    recordMarkerLeft: null,
    progressText: null,
  };

  function _setText(el, key, value) {
    if (el && _hudLast[key] !== value) {
      el.textContent = value;
      _hudLast[key] = value;
    }
  }

  // Renders the lives chip as a horizontal row of hearts. Uses
  // explicit color-emoji codepoints (red heart + black heart) so the
  // colour comes from the glyph itself — avoids OS/font fallback
  // making the U+2665 text glyph render in a tinted near-white.
  // Cached on cur/max so the 120Hz HUD tick only repaints the DOM
  // when the count actually changes.
  function _renderLivesHearts(currentLives, maxLives) {
    if (!livesLeftEl) return;
    const safeMax = Math.max(1, Math.min(20, maxLives | 0));
    const safeCur = Math.max(0, Math.min(safeMax, currentLives | 0));
    const cacheKey = `${safeCur}/${safeMax}`;
    if (_hudLast.livesLeft === cacheKey) return;
    let html = "";
    for (let i = 0; i < safeMax; i += 1) {
      const isAlive = i < safeCur;
      // U+2764 U+FE0F (red heart, emoji presentation) for alive.
      // U+1F5A4 (black heart) for lost.
      const glyph = isAlive ? "❤️" : "\u{1F5A4}";
      html += `<span class="life-heart${isAlive ? "" : " is-lost"}" aria-hidden="true">${glyph}</span>`;
    }
    livesLeftEl.innerHTML = html;
    livesLeftEl.setAttribute("aria-label", `${safeCur} of ${safeMax} lives remaining`);
    _hudLast.livesLeft = cacheKey;
  }

  function updateHud() {
    const goalHeight = summitGoalPx();
    const startHeight = startLineHeightPx();
    const trackDistance = Math.max(1, goalHeight - startHeight);
    const climbedDistance = clamp(currentHeight - startHeight, 0, trackDistance);
    const progressRatio = climbedDistance / trackDistance;
    const levelBestFailedHeight = bestFailedHeightForLevel();
    const levelBestDistance = clamp(levelBestFailedHeight - startHeight, 0, trackDistance);
    const levelBestRatio = levelBestDistance / trackDistance;

    _setText(timeLeftEl, "timeLeft", raceTimerStarted ? formatSeconds(elapsedTime) : "0.0s");
    _renderLivesHearts(lives, maxLivesForRun());
    _setText(currentHeightEl, "currentHeight", formatHeight(currentHeight));

    if (summitProgressFillEl) {
      const fillWidth = `${(progressRatio * 100).toFixed(1)}%`;
      if (_hudLast.progressFillWidth !== fillWidth) {
        summitProgressFillEl.style.width = fillWidth;
        _hudLast.progressFillWidth = fillWidth;
      }
    }
    if (summitRecordMarkerEl) {
      if (levelBestFailedHeight > 0) {
        if (_hudLast.recordMarkerDisplay !== "block") {
          summitRecordMarkerEl.style.display = "block";
          _hudLast.recordMarkerDisplay = "block";
        }
        const markerLeft = `${(levelBestRatio * 100).toFixed(1)}%`;
        if (_hudLast.recordMarkerLeft !== markerLeft) {
          summitRecordMarkerEl.style.left = markerLeft;
          _hudLast.recordMarkerLeft = markerLeft;
        }
      } else if (_hudLast.recordMarkerDisplay !== "none") {
        summitRecordMarkerEl.style.display = "none";
        _hudLast.recordMarkerDisplay = "none";
      }
    }
    if (summitProgressTextEl) {
      // Inline suffix on the Height chip — keep terse so it fits next
      // to the live height value rather than wrapping.
      const progressText = !raceTimerStarted
        ? `/ ${pxToMeters(goalHeight)}m`
        : `${Math.round(progressRatio * 100)}%`;
      _setText(summitProgressTextEl, "progressText", progressText);
    }
  }

  function refreshCharacterColorOptions() {
    if (!characterColorEl) {
      return;
    }
    const tier = normalizeAccountTier(playerProfile.accountTier);
    const current = normalizeCharacterColor(tier, playerProfile.character.color);
    playerProfile.character.color = current;

    // Detect whether this is the swatch-grid form (new) or the legacy
    // <select> (in case something else still mounts the old element).
    // For the grid, render 36 buttons; for the select, fall back to
    // <option> rendering so we don't break older HTML. Both paths
    // converge on data-value / .value reading in onCharacterColorChange.
    const isGrid =
      characterColorEl.tagName !== "SELECT" &&
      characterColorEl.classList.contains("character-color-grid");

    if (isGrid) {
      characterColorEl.dataset.value = current;
      characterColorEl.innerHTML = CHARACTER_COLORS
        .map((color) => {
          const selected = color === current;
          return (
            `<button type="button" class="character-color-swatch` +
            (selected ? " is-selected" : "") +
            `" role="radio" aria-checked="${selected}" ` +
            `data-color="${color}" style="--swatch:${color}" ` +
            `title="${color}"></button>`
          );
        })
        .join("");
    } else {
      // Legacy fallback (kept so a stray older HTML build doesn't break).
      characterColorEl.innerHTML = CHARACTER_COLORS
        .map((color) => `<option value="${color}">${color}</option>`)
        .join("");
      characterColorEl.value = current;
    }
  }

  /**
   * Returns true when the signed-in player carries the ADMIN role (or the
   * legacy is_admin claim). Used to gate dev-mode access — non-admins
   * should never be able to flip Developer Mode on, since the Object
   * Tuner / dev toolbar are level-designer tools that don't make sense
   * for ranked players.
   *
   * Returns false when no token is present so the signed-out path is
   * always treated as 'not admin'.
   */
  function isAdminUser() {
    const claims =
      typeof ecosystem?.getClaims === "function" ? ecosystem.getClaims() : null;
    if (!claims) return false;
    if (Array.isArray(claims.roles) && claims.roles.includes("ADMIN")) {
      return true;
    }
    return claims.is_admin === true;
  }

  function updateDeveloperAccess() {
    const admin = isAdminUser();

    // If a non-admin somehow has dev mode on (legacy localStorage state,
    // hand-edited by a previous admin account, etc.) force it off so they
    // can't keep using dev tools after signing into a non-admin account.
    if (!admin && playerProfile.developerMode) {
      playerProfile.developerMode = false;
      savePlayerProfile();
      if (developerModeEl) developerModeEl.checked = false;
      _dispatchDevModeChanged();
    }

    // Hide the Developer Mode checkbox + label entirely from non-admins so
    // the toggle isn't even visible.  Admins still see it as part of the
    // Customize sub-form.
    const devToggleWrapper = document.getElementById("dev-toggle-wrapper");
    if (devToggleWrapper) {
      devToggleWrapper.style.display = admin ? "" : "none";
    }

    const toggle = document.getElementById("object-tuner-toggle");
    if (toggle) {
      toggle.style.display = playerProfile.developerMode ? "" : "none";
    }
    if (!playerProfile.developerMode) {
      const panel = document.getElementById("object-tuner");
      panel?.classList.add("hidden");
    }
    // Mirror the floating dev toolbar's visibility to the same gate.
    refreshDevToolbar();
  }

  function toggleObjectTuner({ allowEnableDeveloperMode = false } = {}) {
    const panel = document.getElementById("object-tuner");
    if (!panel) {
      return;
    }

    if (!playerProfile.developerMode) {
      if (!allowEnableDeveloperMode) {
        return;
      }
      playerProfile.developerMode = true;
      savePlayerProfile();
      setTunerStatus("Developer mode enabled via Esc.");
      refreshLobbyUi();
    }

    const opening = panel.classList.contains("hidden");
    panel.classList.toggle("hidden");
    if (opening) {
      renderObjectTuner();
    } else {
      // Closing the panel via Esc-toggle — kill the animation loop
      // and dismiss any open Studio modal.
      stopStudioLoop();
      closeStudio();
    }
  }

  function refreshLobbyUi() {
    playerProfile = normalizePlayerProfile(playerProfile);
    if (accountTierEl) {
      accountTierEl.value = playerProfile.accountTier;
    }
    if (developerModeEl) {
      developerModeEl.checked = playerProfile.developerMode;
    }
    refreshCharacterColorOptions();
    updateDeveloperAccess();

    // Populate the home-screen card with live daily-challenge data so the
    // player can see seed / quota / their best at a glance without
    // opening the dashboard. Uses cached values where possible and
    // (asynchronously) refreshes from the API when the player is signed in.
    const today = todayKeyUtc();
    const used = dailyAttemptsUsed(today);
    const dailyLimit = dailyAttemptLimitForTier(playerProfile.accountTier);
    const dailyRemaining = Math.max(0, dailyLimit - used);
    const resetInUtc = formatTimeUntilDailyResetUtc();

    if (lobbyCardDateEl) {
      // Today's date in long form: "Sat, Apr 25" — short enough to share
      // a row with the eyebrow on narrow viewports.
      try {
        lobbyCardDateEl.textContent = new Date().toLocaleDateString(undefined, {
          weekday: "short",
          month: "short",
          day: "numeric",
        });
      } catch {
        lobbyCardDateEl.textContent = today;
      }
    }
    if (lobbyStatGoalEl) {
      lobbyStatGoalEl.textContent = `${DEFAULT_SUMMIT_GOAL_METERS} m`;
    }
    if (lobbyStatSeedEl) {
      const cachedSeed =
        typeof ecosystem?.getDailyChallengeSeed === "function"
          ? ecosystem.getDailyChallengeSeed()
          : null;
      lobbyStatSeedEl.textContent =
        typeof cachedSeed === "string" && cachedSeed.length >= 8
          ? cachedSeed.slice(0, 8)
          : "—";
    }
    if (lobbyStatQuotaEl) {
      lobbyStatQuotaEl.textContent = `${dailyRemaining} of ${dailyLimit}`;
      lobbyStatQuotaEl.classList.toggle("is-quota-empty", dailyRemaining === 0);
    }
    if (lobbyStatBestEl) {
      // Initial render: synchronously show whatever we have cached.
      // The async refresh below replaces this with the server-truth PB
      // when available.
      const localHistory = ecosystem?.getRunHistory?.() ?? [];
      const localBest = localHistory
        .filter(
          (h) =>
            h.time_ms != null &&
            String(h.status || "").toUpperCase() === "CLEAN",
        )
        .sort((a, b) => a.time_ms - b.time_ms)[0];
      if (localBest) {
        lobbyStatBestEl.textContent = `${(localBest.time_ms / 1000).toFixed(1)}s`;
        lobbyStatBestEl.classList.add("is-pb");
      } else {
        lobbyStatBestEl.textContent = "—";
        lobbyStatBestEl.classList.remove("is-pb");
      }
    }
    // Async server-truth PB refresh — fire-and-forget; don't block the
    // sync render path. Works only for signed-in players.
    if (lobbyStatBestEl && typeof ecosystem?.getMyDailyStats === "function") {
      ecosystem.getMyDailyStats().then((stats) => {
        if (!stats || stats.daily_best_ms == null) return;
        lobbyStatBestEl.textContent = `${(stats.daily_best_ms / 1000).toFixed(1)}s`;
        lobbyStatBestEl.classList.add("is-pb");
      }).catch(() => {});
    }

    // Server-truth quota reconciliation. The player's local
    // playerProfile.dailyAttempts counter is fast (drives the
    // synchronous run-access gate in evaluateRunAccess) but it's
    // *advisory* — the server is the authority via attempt_quotas.
    // After an admin reset, or if the player played in a different
    // browser, the local counter can lag. Pull /players/{id}/quota
    // when signed in and overwrite the local counter to match. Both
    // the lobby card and the next evaluateRunAccess call see the
    // reconciled value.
    if (typeof ecosystem?.getMyQuota === "function") {
      ecosystem.getMyQuota().then((quota) => {
        if (!quota || typeof quota.used_count !== "number") return;
        const localUsed = dailyAttemptsUsed(today);
        if (localUsed !== quota.used_count) {
          if (quota.used_count <= 0) {
            delete playerProfile.dailyAttempts[today];
          } else {
            playerProfile.dailyAttempts[today] = quota.used_count;
          }
          savePlayerProfile();
          // Re-render the quota chip with server values without
          // running the full refreshLobbyUi (which would re-trigger
          // this fetch and loop).
          if (lobbyStatQuotaEl) {
            const remaining = Math.max(0, quota.cap - quota.used_count);
            lobbyStatQuotaEl.textContent = `${remaining} of ${quota.cap}`;
            lobbyStatQuotaEl.classList.toggle(
              "is-quota-empty",
              remaining === 0,
            );
          }
          if (lobbyNoteEl) {
            const p = playerProfile.progression;
            const streakText =
              p.currentStreak > 0
                ? ` · streak ${p.currentStreak}/${p.streakTargetDays}`
                : "";
            const remaining = Math.max(0, quota.cap - quota.used_count);
            lobbyNoteEl.textContent =
              remaining === 0
                ? `Quota exhausted — resets in ${formatTimeUntilDailyResetUtc()} UTC${streakText}`
                : `Resets in ${formatTimeUntilDailyResetUtc()} UTC${streakText}`;
          }
        }
      }).catch(() => {});
    }

    if (lobbyNoteEl) {
      // Trim the verbose multi-clause note to a single status line. Streak
      // and statuses move into the dashboard's Profile tab in a later pass.
      const p = playerProfile.progression;
      const streakText =
        p.currentStreak > 0
          ? ` · streak ${p.currentStreak}/${p.streakTargetDays}`
          : "";
      lobbyNoteEl.textContent =
        dailyRemaining === 0
          ? `Quota exhausted — resets in ${resetInUtc} UTC${streakText}`
          : `Resets in ${resetInUtc} UTC${streakText}`;
    }
  }

  function setOverlayVariant(variant = "default") {
    overlayEl.classList.remove("overlay-celebration");
    if (variant === "celebration") {
      overlayEl.classList.add("overlay-celebration");
    }
  }

  function showOverlay(title, message, buttonLabel, options = {}) {
    setOverlayVariant(options.variant ?? "default");
    overlayEl.classList.toggle("overlay-show-lobby", Boolean(options.showLobby));
    overlayEl.classList.toggle("overlay-show-postrun", Boolean(options.showPostRun));
    overlayTitleEl.textContent = title;
    overlayMessageEl.textContent = message;
    overlayButtonEl.textContent = buttonLabel;
    overlayButtonEl.disabled = false;
    overlayEl.classList.remove("hidden");
    // Kick the idle character render loop whenever the lobby comes up;
    // it self-suspends when the home screen leaves the viewport so we
    // don't need to remember to stop it here.
    if (typeof _ensureHomeCharacterLoop === "function") {
      _ensureHomeCharacterLoop();
    }
  }

  function hideOverlay() {
    setOverlayVariant("default");
    overlayEl.classList.remove("overlay-show-lobby");
    overlayEl.classList.remove("overlay-show-postrun");
    overlayEl.classList.add("hidden");
  }

  // ──────────────────────────────────────────────────────────────────────
  // Post-run screen
  // ──────────────────────────────────────────────────────────────────────
  // Rich result panel that replaces the old single-line 'Height: ...'
  // overlay message. Renders synchronously from local data, then
  // asynchronously fetches today's leaderboard + the player's
  // server-truth PB to fill in rank and PB-delta.
  //
  // Called from endRun() in two flavours:
  //   - reason === "summit" → 'Summit Reached!' header, summit time
  //   - reason === "lives"  → 'Out of Lives' header, peak height instead
  //
  // The standard overlay title/message become a quick subtitle line
  // ('Today's Daily · 17.4s') and the rich card carries the rest.

  function _formatPostRunTime(ms) {
    if (ms == null || !Number.isFinite(ms)) return "—";
    return `${(ms / 1000).toFixed(1)}s`;
  }

  function _renderPostRunRows(meta) {
    if (!postrunRowsEl) return;
    const rows = [];
    if (meta.kind === "summit") {
      // Hero time + delta now live in the card header (postrun-card__hero).
      // The rows underneath carry the *added* context that the hero
      // doesn't already convey: best of the day, death count, and a
      // Flawless badge when the run was deathless. Rank used to live
      // here too but the leaderboard list below already shows it
      // implicitly via the highlighted .is-me row — drop the duplicate.
      rows.push(
        `<div class="postrun-row">
           <span>Best today</span>
           <strong id="postrun-row-pb">—</strong>
           <span></span>
         </div>`,
      );
      rows.push(
        `<div class="postrun-row">
           <span>Deaths</span>
           <strong>${meta.deaths}</strong>
           <span class="postrun-flawless"${meta.deaths === 0 ? "" : " hidden"}>✨ Flawless</span>
         </div>`,
      );
    } else {
      rows.push(
        `<div class="postrun-row">
           <span>Peak height</span>
           <strong>${formatHeight(meta.peakPx)}</strong>
           <span></span>
         </div>`,
      );
      rows.push(
        `<div class="postrun-row">
           <span>Time</span>
           <strong>${_formatPostRunTime(meta.timeMs)}</strong>
           <span></span>
         </div>`,
      );
      rows.push(
        `<div class="postrun-row">
           <span>Deaths</span>
           <strong>${meta.deaths}</strong>
           <span></span>
         </div>`,
      );
    }
    if (meta.blemishReason) {
      rows.push(
        `<div class="postrun-row">
           <span>Blemished</span>
           <strong>${escapeHtml(meta.blemishReason)}</strong>
           <span></span>
         </div>`,
      );
    }
    postrunRowsEl.innerHTML = rows.join("");
  }

  // ──────────────────────────────────────────────────────────────────────
  // Placement banner — populated from the /run/submit response
  // ──────────────────────────────────────────────────────────────────────
  // The banner answers "where did I land today?" the moment a CLEAN
  // summit-completing run finishes. Populated by:
  //   1. The synchronous post-run renderer reads ecosystem.getLastOutcome()
  //      in case the async submit already resolved (fast path on retries
  //      or instant-network sessions).
  //   2. The 'sky-sprint:run-outcome' window event — dispatched by
  //      sky-sprint-api.js when the async submit lands a new outcome —
  //      fills in the banner the typical 100-400ms after summit.
  //   3. As a defensive fallback, /placement/today is polled if the
  //      receipt didn't carry a placement block (e.g. server-side
  //      placement compute hit its defensive try/except).
  // The banner is only shown for summit runs; non-summit / blemished
  // attempts hide it entirely.
  // Friendly short label for the configured rollover TZ, used in
  // copy like 'tomorrow at midnight PT'. Only handles the zones we
  // actually care about; falls back to "midnight (server time)".
  function _resetLabelFromTz(tzName) {
    if (typeof tzName !== "string") return "midnight (server time)";
    if (tzName === "America/Los_Angeles") return "midnight PT";
    if (tzName === "UTC") return "midnight UTC";
    if (tzName.startsWith("America/")) return `midnight ${tzName.split("/")[1].replace("_", " ")}`;
    return `midnight (${tzName})`;
  }

  function _hidePlacementBanner() {
    if (!postrunPlacementEl) return;
    postrunPlacementEl.setAttribute("hidden", "");
    if (postrunPlacementHeadlineEl) postrunPlacementHeadlineEl.textContent = "—";
    if (postrunPlacementSubEl) postrunPlacementSubEl.textContent = "";
  }

  function _renderPlacementBanner(placement) {
    if (!postrunPlacementEl || !postrunPlacementHeadlineEl) return;
    if (
      !placement
      || !Number.isFinite(placement.rank)
      || !Number.isFinite(placement.total_players)
    ) {
      _hidePlacementBanner();
      return;
    }

    const tierEmoji = placement.tier_emoji || "🏅";
    const rank = placement.rank;
    const total = placement.total_players;
    const pctTop = Number.isFinite(placement.percentile_top)
      ? Math.max(0.1, placement.percentile_top)
      : null;

    let headline;
    if (total === 1) {
      // 'top 100% of 1 player' reads like a joke. Surface the moment
      // honestly — they set the bar and there's no ranking yet.
      headline = `${tierEmoji} First run on the board today — set the bar!`;
    } else if (pctTop != null) {
      headline = `${tierEmoji} You placed in the top ${pctTop}% — #${rank} of ${total} players.`;
    } else {
      headline = `${tierEmoji} You placed #${rank} of ${total} players.`;
    }

    // Finalization copy honours the configured daily-rollover TZ
    // instead of hard-coding 'midnight UTC' (which is no longer when
    // the day actually rolls over).
    const tzLabel = _resetLabelFromTz(
      window.SkySprintEcosystem?.getDailyTz?.() || "America/Los_Angeles",
    );
    const sub = placement.is_finalized
      ? `Finalized ${placement.tier_label ? `as ${placement.tier_label}` : ""}.`.trim()
      : `Tomorrow at ${tzLabel}, your placement & rewards will be finalized.`;

    postrunPlacementHeadlineEl.textContent = headline;
    if (postrunPlacementSubEl) postrunPlacementSubEl.textContent = sub;
    postrunPlacementEl.removeAttribute("hidden");
  }

  function _onRunOutcomeEvent(event) {
    const placement = event?.detail?.outcome?.placement;
    if (placement) _renderPlacementBanner(placement);
  }
  window.addEventListener("sky-sprint:run-outcome", _onRunOutcomeEvent);

  // Submit-failure safety net: if the async /run/submit failed, the
  // API client stashed the run to localStorage and dispatched this
  // event. Replace the placement banner with a "saved locally" UI
  // so the player knows their time wasn't lost — and gets a Retry
  // button to attempt republishing once they're re-authed.
  function _onRunSubmitFailedEvent(event) {
    const entry = event?.detail?.entry;
    if (!entry) return;
    _renderStashBanner(entry);
  }
  window.addEventListener("sky-sprint:run-submit-failed", _onRunSubmitFailedEvent);

  function _renderStashBanner(entry) {
    if (!postrunPlacementEl || !postrunPlacementHeadlineEl) return;
    const seconds = entry.timeMs != null
      ? `${(entry.timeMs / 1000).toFixed(2)}s`
      : "—";
    const summit = entry.wasSummit ? "summit" : "attempt";
    postrunPlacementHeadlineEl.textContent =
      `💾 Run saved locally — ${seconds} ${summit}`;
    if (postrunPlacementSubEl) {
      postrunPlacementSubEl.innerHTML =
        `Couldn't publish to the leaderboard right now. ` +
        `<button type="button" id="postrun-stash-retry" ` +
        `style="appearance:none;border:0;background:transparent;` +
        `color:inherit;text-decoration:underline;cursor:pointer;` +
        `font:inherit;padding:0">Retry now</button> ` +
        `or sign in via the menu to republish later.`;
      // Wire the retry button (after innerHTML so the element exists).
      const retryBtn = document.getElementById("postrun-stash-retry");
      retryBtn?.addEventListener("click", async () => {
        if (typeof ecosystem?.retryStashedRun !== "function") return;
        retryBtn.disabled = true;
        retryBtn.textContent = "Retrying…";
        const result = await ecosystem.retryStashedRun(entry.stashId);
        if (result?.ok && result.receipt?.placement) {
          _renderPlacementBanner(result.receipt.placement);
        } else if (result?.ok) {
          // Submission succeeded but no placement (non-summit, etc.) —
          // hide the banner since there's nothing celebratory to show.
          _hidePlacementBanner();
        } else {
          // Still failed — restore the banner with the reason so the
          // player can decide to sign in and try again later.
          retryBtn.disabled = false;
          retryBtn.textContent = "Retry now";
          if (postrunPlacementSubEl) {
            postrunPlacementSubEl.textContent =
              result?.message
                ? `Retry failed: ${result.message}. Run is still saved locally.`
                : "Retry failed. Run is still saved locally.";
          }
        }
      });
    }
    postrunPlacementEl.removeAttribute("hidden");
  }

  async function _refreshPlacementFromApi() {
    // Defensive fallback: if the receipt didn't carry a placement
    // block (server-side compute failure) but /placement/today
    // succeeds, fill in the banner from there. No-op when the player
    // isn't signed in or has no qualifying entry yet.
    if (typeof ecosystem?.getMyPlacementToday !== "function") return;
    try {
      const placement = await ecosystem.getMyPlacementToday();
      if (placement) _renderPlacementBanner(placement);
    } catch {
      // Silent — the banner just stays hidden.
    }
  }

  async function _refreshPostRunFromApi(meta) {
    // Placement banner — sync read from getLastOutcome (in case the
    // async submit resolved before this render), then async fallback
    // to /placement/today. The 'sky-sprint:run-outcome' event handles
    // the typical "submit resolves shortly after the screen shows" case.
    if (meta.kind === "summit") {
      const lastOutcome = ecosystem?.getLastOutcome?.() ?? null;
      if (lastOutcome?.placement) {
        _renderPlacementBanner(lastOutcome.placement);
      } else {
        _hidePlacementBanner();
        // Try /placement/today as fallback after a short delay so the
        // server has a chance to commit the leaderboard refresh.
        setTimeout(_refreshPlacementFromApi, 600);
      }
    } else {
      _hidePlacementBanner();
    }

    if (typeof ecosystem?.getMyDailyStats === "function") {
      try {
        const stats = await ecosystem.getMyDailyStats();
        const pbMs = stats?.daily_best_ms ?? null;
        const pbEl = document.getElementById("postrun-row-pb");
        // Delta now lives in the card header next to the hero time so
        // the comparison reads at a glance instead of being buried in
        // a row. Label says 'best today' (the data source is
        // daily_best_ms) — the old 'vs PB' wording was misleading
        // because lifetime PB was never compared here.
        const deltaEl = document.getElementById("postrun-card-delta");
        if (pbEl) pbEl.textContent = _formatPostRunTime(pbMs);
        if (deltaEl && meta.kind === "summit") {
          deltaEl.classList.remove("is-pb", "is-slower");
          if (pbMs == null || meta.timeMs <= pbMs) {
            deltaEl.textContent = "✨ NEW BEST";
            deltaEl.classList.add("is-pb");
            deltaEl.removeAttribute("hidden");
          } else {
            const diff = (meta.timeMs - pbMs) / 1000;
            deltaEl.textContent = `+${diff.toFixed(2)}s vs best today`;
            deltaEl.classList.add("is-slower");
            deltaEl.removeAttribute("hidden");
          }
        }
      } catch {
        // ignore — rows already show '—' fallbacks
      }
    }

    if (typeof ecosystem?.getLeaderboardToday === "function") {
      try {
        const board = await ecosystem.getLeaderboardToday();
        if (!board || !Array.isArray(board.entries)) return;
        const claims = ecosystem?.getClaims?.() ?? null;
        const myId = claims?.sub || null;
        const myEntry = myId
          ? board.entries.find((e) => e.player_id === myId)
          : null;
        // Rank row dropped — the .is-me highlight in the list below
        // already conveys it. Render top 5 + the player's row if
        // they're outside top 5.
        const top = board.entries.slice().sort((a, b) => a.rank - b.rank).slice(0, 5);
        const includesMe = myEntry && top.some((e) => e.player_id === myId);
        const list = postrunLeaderboardListEl;
        if (!list) return;
        const rowsHtml = top.map((e) =>
          `<li class="${e.player_id === myId ? "is-me" : ""}">
             <span>#${e.rank}</span>
             <span>${escapeHtml(e.username || String(e.player_id).slice(0, 8))}</span>
             <span>${_formatPostRunTime(e.time_ms)}</span>
           </li>`,
        );
        if (myEntry && !includesMe) {
          rowsHtml.push(
            `<li class="is-me">
               <span>#${myEntry.rank}</span>
               <span>${escapeHtml(myEntry.username || "you")}</span>
               <span>${_formatPostRunTime(myEntry.time_ms)}</span>
             </li>`,
          );
        }
        if (rowsHtml.length === 0) {
          list.innerHTML =
            '<li class="postrun-leaderboard__empty">No entries yet today.</li>';
        } else {
          list.innerHTML = rowsHtml.join("");
        }
      } catch {
        if (postrunLeaderboardListEl) {
          postrunLeaderboardListEl.innerHTML =
            '<li class="postrun-leaderboard__empty">Leaderboard unavailable.</li>';
        }
      }
    }
  }

  function showPostRunScreen(meta) {
    const isSummit = meta.kind === "summit";
    const isTest = !!meta.isTest;
    if (postrunEyebrowEl) {
      postrunEyebrowEl.textContent = isTest
        ? (isSummit ? "🧪 Test summit" : "🧪 Test ended")
        : (isSummit ? "Summit Reached!" : "Out of Lives");
      postrunEyebrowEl.classList.toggle("is-summit", isSummit && !isTest);
      postrunEyebrowEl.classList.toggle("is-fail", !isSummit && !isTest);
    }
    if (postrunTimeEl) {
      postrunTimeEl.textContent = isSummit
        ? _formatPostRunTime(meta.timeMs)
        : formatHeight(meta.peakPx);
    }
    // Reset the hero delta to hidden — the async stats fetch will
    // populate it (or leave it hidden when no comparison applies,
    // e.g. non-summit / pre-fetch / no daily best yet).
    const cardDelta = document.getElementById("postrun-card-delta");
    if (cardDelta) {
      cardDelta.textContent = "";
      cardDelta.classList.remove("is-pb", "is-slower");
      cardDelta.setAttribute("hidden", "");
    }
    _renderPostRunRows(meta);
    if (postrunLeaderboardListEl) {
      // Test runs never touched a server, so there's no leaderboard
      // / PB / rank to fetch — show a static note instead of 'Loading…'.
      postrunLeaderboardListEl.innerHTML = isTest
        ? '<li class="postrun-leaderboard__empty">Test run — not submitted, no rank.</li>'
        : '<li class="postrun-leaderboard__loading">Loading…</li>';
    }
    showOverlay(
      "Sky Sprint",
      "",
      isTest ? "▶ Run Test Again" : "▶ Run Again",
      { showPostRun: true },
    );
    overlayMessageEl.textContent = isTest
      ? `Test play · ${meta.testLevelName || "library level"}`
      : (isSummit ? "Today's Daily Challenge" : "Press Run Again or Menu to continue.");
    if (!isTest) {
      _refreshPostRunFromApi(meta).catch(() => {});
    }
  }

  // Cached for the post-run renderer + the Main Menu / Level Selector
  // action handlers so they can read the just-completed run's context
  // (e.g. for telemetry hooks added later).
  let _lastPostRunMeta = null;

  // ──────────────────────────────────────────────────────────────────────
  // Test-play mode (admin/dev — preview a saved level without submitting)
  // ──────────────────────────────────────────────────────────────────────
  // Kicked off from the Admin tab's library '▶ Test play' button.
  // Loads a snapshot directly, runs the game loop normally, but skips
  // every API call (no /run/start, no /run/submit, no quota debit).
  // The post-run screen flags the result as 'test' so it's clear the
  // time isn't going to the leaderboard.
  let _testPlayActive = false;
  let _testPlayMeta = null; // { snapshot, levelName }
  let _testBadgeEl = null;

  function _ensureTestBadge() {
    if (_testBadgeEl) return _testBadgeEl;
    _testBadgeEl = document.createElement("div");
    _testBadgeEl.id = "test-play-badge";
    Object.assign(_testBadgeEl.style, {
      position: "fixed",
      top: "3.6rem",
      left: "0.7rem",
      padding: "0.32rem 0.7rem",
      background: "rgba(245, 179, 76, 0.92)",
      color: "#1f1d1b",
      borderRadius: "999px",
      font: "600 12px/1.2 system-ui, -apple-system, 'Segoe UI', sans-serif",
      letterSpacing: "0.04em",
      zIndex: "12",
      pointerEvents: "none",
      boxShadow: "0 2px 8px rgba(0,0,0,0.3)",
      display: "none",
    });
    document.body.appendChild(_testBadgeEl);
    return _testBadgeEl;
  }
  function _showTestBadge(label) {
    const el = _ensureTestBadge();
    el.textContent = label || "🧪 TEST RUN — won't count";
    el.style.display = "block";
  }
  function _hideTestBadge() {
    const el = _ensureTestBadge();
    el.style.display = "none";
  }

  /**
   * Start a test run against the given snapshot. Does not call any
   * /run/* endpoints — the run is purely local. On endRun, the result
   * shows a 'test' post-run panel.
   */
  function devTestPlaySnapshot(snapshot, levelName = "library level") {
    if (!playerProfile.developerMode) return;
    if (!snapshot || typeof snapshot !== "object") {
      console.warn("[test-play] no snapshot");
      return;
    }
    _testPlayActive = true;
    _testPlayMeta = { snapshot, levelName };
    abandonActiveRun("test_play_replace");
    activeRunSession = null;
    clearInput();
    try {
      loadWorldFromSnapshot(snapshot);
    } catch (err) {
      console.error("[test-play] loadWorldFromSnapshot threw:", err);
      _testPlayActive = false;
      _testPlayMeta = null;
      _hideTestBadge();
      showDevToast("⚠️ Test play failed — bad snapshot");
      return;
    }
    gameState = "countdown";
    countdownElapsed = 0;
    raceTimerStarted = false;
    hideOverlay();
    showCountdown("3");
    _showTestBadge(`🧪 TEST · ${levelName}`);
    showDevToast(`🧪 Test play started — ${levelName}`);
  }

  function devExitTestPlay() {
    _testPlayActive = false;
    _testPlayMeta = null;
    _hideTestBadge();
  }

  // Local cache of player-facing settings (reduce motion, show FPS, etc).
  // Settings live in localStorage and are surfaced through the dashboard's
  // Settings tab. We mirror them here so per-frame consumers (draw,
  // celebration spawn, FPS overlay) can read without touching the API.
  let _playerSettings = (typeof ecosystem?.getSettings === "function"
    ? ecosystem.getSettings()
    : null) || {
    reduceMotion: false,
    showFps: false,
    sfxVolume: 0.8,
    musicVolume: 0.5,
  };
  window.addEventListener("sky-sprint:settings-changed", (event) => {
    _playerSettings = event.detail || _playerSettings;
    _refreshFpsCounterVisibility();
  });

  // When auth state changes (login / logout / refresh), re-evaluate the
  // role-gated UI: the Developer Mode checkbox should hide for non-admin
  // accounts, and any dev mode flag carried over from a previous admin
  // session should be cleared. refreshLobbyUi() also re-renders the
  // identity widget label and the lobby card stats.
  window.addEventListener("sky-sprint:auth-changed", () => {
    refreshLobbyUi();
  });

  // ──────────────────────────────────────────────────────────────────────
  // FPS counter (settings-controlled)
  // ──────────────────────────────────────────────────────────────────────
  // Toggled by Settings → Display → 'Show FPS counter'. A tiny pinned
  // readout in the top-left below the HUD chips. Updated once per second
  // (rolling average of frames during the previous second) so the value
  // doesn't flicker each frame.
  let _fpsEl = null;
  let _fpsFrameCount = 0;
  let _fpsLastSampleAt = 0;
  function _ensureFpsEl() {
    if (_fpsEl) return _fpsEl;
    _fpsEl = document.createElement("div");
    _fpsEl.id = "fps-counter";
    Object.assign(_fpsEl.style, {
      position: "fixed",
      // Sits below the identity widget (which is at top: 0.75rem,
      // ~2.6rem tall) so the two never collide.
      top: "3.6rem",
      right: "0.7rem",
      padding: "0.18rem 0.55rem",
      background: "rgba(7, 32, 58, 0.78)",
      color: "#f3f8fc",
      borderRadius: "0.35rem",
      fontFamily: "monospace",
      fontSize: "11px",
      letterSpacing: "0.04em",
      zIndex: "11",
      pointerEvents: "none",
      display: "none",
    });
    document.body.appendChild(_fpsEl);
    return _fpsEl;
  }
  function _refreshFpsCounterVisibility() {
    const el = _ensureFpsEl();
    el.style.display = _playerSettings.showFps ? "block" : "none";
  }
  function _tickFpsCounter(now) {
    if (!_playerSettings.showFps) return;
    _fpsFrameCount += 1;
    if (now - _fpsLastSampleAt >= 1000) {
      const fps = Math.round((_fpsFrameCount * 1000) / (now - _fpsLastSampleAt));
      const el = _ensureFpsEl();
      el.textContent = `${fps} fps`;
      _fpsFrameCount = 0;
      _fpsLastSampleAt = now;
    }
  }

  // Lightweight bottom-of-screen toast for dev-mode keystroke confirmation
  // (currently F8 snapshot capture). Auto-fades after ~3.5s. Re-uses the
  // same DOM node so rapid presses don't stack.
  let _devToastTimer = null;
  function showDevToast(message) {
    let toast = document.getElementById("dev-toast");
    if (!toast) {
      toast = document.createElement("div");
      toast.id = "dev-toast";
      Object.assign(toast.style, {
        position: "fixed",
        left: "50%",
        bottom: "32px",
        transform: "translateX(-50%)",
        background: "rgba(20, 26, 36, 0.95)",
        border: "1px solid #4fa3ff",
        color: "#e7edf3",
        padding: "10px 16px",
        borderRadius: "8px",
        font: "14px/1.4 system-ui, -apple-system, 'Segoe UI', sans-serif",
        zIndex: "9999",
        boxShadow: "0 6px 24px rgba(0,0,0,0.4)",
        pointerEvents: "none",
        transition: "opacity 0.2s ease",
        opacity: "0",
      });
      document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.style.opacity = "1";
    if (_devToastTimer) clearTimeout(_devToastTimer);
    _devToastTimer = setTimeout(() => {
      toast.style.opacity = "0";
    }, 3500);
  }

  // ──────────────────────────────────────────────────────────────────────
  // Dev-mode level-locking actions
  // ──────────────────────────────────────────────────────────────────────
  // Three named actions used by both the on-screen #dev-toolbar buttons
  // and the F7/F8/F9 keyboard accelerators. Centralising the logic here
  // keeps the two surfaces in lockstep so the toolbar can never drift
  // from the keystroke behaviour.

  function devRerollLayout() {
    if (!playerProfile.developerMode) return;
    _devRerollOffset += 1;
    configureRunRandom(runModeCode);
    try {
      resetWorld();
    } catch (err) {
      console.error("[reroll] resetWorld threw:", err);
    }
    gameState = "countdown";
    raceTimerStarted = false;
    hideOverlay();
    showCountdown("3");
    showDevToast(`🎲 Rerolled layout (variant #${_devRerollOffset})`);
    refreshDevToolbar();
  }

  function devCaptureSnapshot() {
    if (!playerProfile.developerMode) return;
    const snapshot = serializeWorld();
    window.__skySprintLastSnapshot = snapshot;
    const jsonSize = JSON.stringify(snapshot).length;
    try {
      console.log("[snapshot] captured", snapshot);
      console.log("[snapshot] JSON size:", jsonSize, "bytes");
    } catch (_err) {
      // ignore — devtools-only
    }
    let saved = false;
    let seedShort = "(no seed)";
    try {
      const seedValue =
        typeof ecosystem?.getDailyChallengeSeed === "function"
          ? ecosystem.getDailyChallengeSeed()
          : null;
      if (typeof seedValue === "string" && seedValue.length >= 8) {
        seedShort = seedValue.slice(0, 8);
      }
      const payload = {
        snapshot,
        capturedAt: new Date().toISOString(),
        seedValue: typeof seedValue === "string" ? seedValue : null,
        date: todayKeyUtc(),
      };
      localStorage.setItem(
        "skysprint:lastCapturedSnapshot",
        JSON.stringify(payload),
      );
      console.log("[snapshot] saved to localStorage for admin lock UI");
      saved = true;
    } catch (err) {
      console.warn("[snapshot] localStorage save failed:", err);
    }
    showDevToast(
      saved
        ? `📸 Snapshot captured (${(jsonSize / 1024).toFixed(1)} KB · seed ${seedShort}) — open the menu → Admin tab to lock`
        : "📸 Snapshot captured but localStorage save failed (see console)",
    );
    refreshDevToolbar();
  }

  // Direct save-to-library from inside edit mode — eliminates the
  // capture-then-open-dashboard-then-save hop that was the worst
  // friction in the level-creation flow. POSTs straight to
  // /admin/levels via the SkySprintEcosystem export. Admin-only;
  // gracefully degrades when offline / not signed in.
  async function devSaveToLibrary() {
    if (!playerProfile.developerMode) return;
    const eco = window.SkySprintEcosystem;
    if (typeof eco?.saveAdminLevel !== "function") {
      showDevToast("⚠️ Library save unavailable — sky-sprint-api.js not loaded");
      return;
    }
    const claims = typeof eco.getClaims === "function" ? eco.getClaims() : null;
    if (!claims) {
      showDevToast("⚠️ Sign in via the menu first (Account tab) — saves are admin-only");
      return;
    }
    const isAdmin =
      (Array.isArray(claims.roles) && claims.roles.includes("ADMIN"))
      || claims.is_admin === true;
    if (!isAdmin) {
      showDevToast("⚠️ Saving to the Level Library requires an admin account");
      return;
    }

    const defaultName = `Edit ${new Date().toLocaleString(undefined, {
      month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
    })}`;
    const name = window.prompt(
      "Save current world to Level Library.\nName:",
      defaultName,
    );
    if (name == null) return; // cancelled
    const trimmed = name.trim();
    if (!trimmed) {
      showDevToast("⚠️ Name required to save");
      return;
    }
    const tagsRaw = window.prompt(
      "Tags (comma-separated, optional):",
      "",
    );
    if (tagsRaw == null) return; // cancelled

    const snapshot = serializeWorld();
    window.__skySprintLastSnapshot = snapshot;
    const tags = tagsRaw
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    const score = typeof eco.scoreLevelSnapshot === "function"
      ? eco.scoreLevelSnapshot(snapshot)
      : { difficulty_score: null, estimated_completion_seconds: null };

    showDevToast("💾 Saving to Level Library…");
    try {
      const created = await eco.saveAdminLevel({
        name: trimmed,
        tags,
        snapshot,
        difficulty_score: score.difficulty_score,
        estimated_completion_seconds: score.estimated_completion_seconds,
      });
      const idShort = String(created?.level_id || "").slice(0, 8);
      showDevToast(
        `✅ Saved '${trimmed}' to Library (${idShort}) — open Library tab to lock it to a date`,
      );
    } catch (err) {
      console.warn("[library] save failed:", err);
      showDevToast(`❌ Save failed: ${err.message || "unknown error"}`);
    }
  }

  function devReloadSnapshot() {
    if (!playerProfile.developerMode) return;
    const snap = window.__skySprintLastSnapshot;
    if (!snap) {
      console.warn("[snapshot] no captured snapshot — press F8 first");
      showDevToast("⚠️ No snapshot captured yet — capture one first");
      return;
    }
    loadWorldFromSnapshot(snap);
    gameState = "running";
    raceTimerStarted = true;
    showDevToast("🔁 Reloaded from snapshot");
  }

  function devValidateLevel() {
    if (!playerProfile.developerMode) return;
    const issues = validateLevelReachability();

    // Always dump a full level shape report so 'all reachable' bug reports
    // have something to investigate. We surface:
    //   - Total platform count and y-range
    //   - Player's current altitude and the bucket they're in
    //   - The 6 buckets immediately above the player (pasteable)
    //   - Viewport dimensions (small viewport = camera may hide upper rows)
    const buckets = _bucketsForReport();
    const playerAltMeters = pxToMeters(-player.y);
    const bucketIndex = buckets.findIndex(
      (b) => b.repY <= player.y + VALIDATOR_BUCKET_TOLERANCE,
    );
    const upperSlice = buckets.slice(
      Math.max(0, bucketIndex - 1),
      Math.min(buckets.length, bucketIndex + 7),
    ).map((b) => ({
      altMeters: pxToMeters(-b.repY),
      y: Math.round(b.repY),
      count: b.platforms.length,
      xs: b.platforms.map((p) => Math.round(p.x)),
    }));

    const summary = {
      platformCount: platforms.length,
      bucketCount: buckets.length,
      lowestAltMeters: pxToMeters(-buckets[0]?.repY ?? 0),
      highestAltMeters: pxToMeters(-buckets[buckets.length - 1]?.repY ?? 0),
      playerAltMeters,
      playerY: Math.round(player.y),
      playerX: Math.round(player.x),
      playerBucketIndex: bucketIndex,
      viewportWidth,
      viewportHeight: Math.round(viewportHeight),
      cameraLookAhead: Math.round(viewportHeight * 0.62),
      around_player: upperSlice,
    };
    console.log("[level-validator] level shape report:", summary);

    if (issues.length === 0) {
      console.log("[level-validator] all rows reachable ✓");
      showDevToast(
        `✅ Level reachable · ${platforms.length} platforms · ` +
          `you're at ${playerAltMeters}m (bucket ${bucketIndex}/${buckets.length})`,
      );
      return;
    }
    console.warn(
      `[level-validator] ${issues.length} unreachable gap${issues.length === 1 ? "" : "s"} found:`,
      issues,
    );
    const worst = issues.reduce((acc, cur) => {
      const score = (Number.isFinite(cur.bestDy) ? cur.bestDy : 999) +
                    (Number.isFinite(cur.bestEdgeDx) ? cur.bestEdgeDx : 999);
      const accScore = (Number.isFinite(acc.bestDy) ? acc.bestDy : 999) +
                       (Number.isFinite(acc.bestEdgeDx) ? acc.bestEdgeDx : 999);
      return score > accScore ? cur : acc;
    });
    showDevToast(
      `❌ ${issues.length} unreachable gap${issues.length === 1 ? "" : "s"} — ` +
        `worst at ${worst.fromAltMeters}m→${worst.toAltMeters}m ` +
        `(dy=${worst.bestDy} dx=${worst.bestEdgeDx}) — see console`,
    );
  }

  // Reused by both validateLevelReachability() and devValidateLevel().
  function _bucketsForReport() {
    const sorted = [...platforms].sort((a, b) => b.y - a.y);
    const buckets = [];
    let cur = null;
    for (const p of sorted) {
      if (!cur || Math.abs(p.y - cur.repY) > VALIDATOR_BUCKET_TOLERANCE) {
        cur = { repY: p.y, platforms: [p] };
        buckets.push(cur);
      } else {
        cur.platforms.push(p);
      }
    }
    return buckets;
  }

  // ──────────────────────────────────────────────────────────────────────
  // Floating dev toolbar
  // ──────────────────────────────────────────────────────────────────────
  // Shown only while developer mode is on. Three labelled buttons mirror
  // the F7/F8/F9 keystrokes so the workflow is discoverable without
  // memorising function keys (which clash with browser shortcuts on some
  // platforms anyway).

  function ensureDevToolbar() {
    let bar = document.getElementById("dev-toolbar");
    if (bar) return bar;
    bar = document.createElement("div");
    bar.id = "dev-toolbar";
    Object.assign(bar.style, {
      position: "fixed",
      // Anchored to bottom-right so it stays clear of the top HUD chip
      // strip (time/lives/height/peak/zone/seed/summit) and the bottom
      // controls hint. Sits above the controls hint with a safe margin.
      right: "12px",
      bottom: "64px",
      display: "none",
      flexDirection: "column",
      gap: "6px",
      padding: "10px",
      background: "rgba(20, 26, 36, 0.92)",
      border: "1px solid #4fa3ff",
      borderRadius: "10px",
      boxShadow: "0 6px 22px rgba(0,0,0,0.45)",
      zIndex: "9998",
      font: "12px/1.3 system-ui, -apple-system, 'Segoe UI', sans-serif",
      color: "#e7edf3",
      minWidth: "184px",
    });

    const heading = document.createElement("div");
    heading.textContent = "Dev — Daily Lock";
    Object.assign(heading.style, {
      fontWeight: "700",
      fontSize: "11px",
      textTransform: "uppercase",
      letterSpacing: "0.06em",
      color: "#8eb4d6",
      marginBottom: "2px",
    });
    bar.appendChild(heading);

    const makeButton = (label, sublabel, onClick) => {
      const btn = document.createElement("button");
      btn.type = "button";
      Object.assign(btn.style, {
        display: "flex",
        flexDirection: "column",
        alignItems: "flex-start",
        gap: "1px",
        padding: "7px 10px",
        background: "rgba(79, 163, 255, 0.14)",
        border: "1px solid rgba(79, 163, 255, 0.45)",
        borderRadius: "6px",
        color: "#e7edf3",
        cursor: "pointer",
        font: "inherit",
        textAlign: "left",
      });
      btn.addEventListener("mouseenter", () => {
        btn.style.background = "rgba(79, 163, 255, 0.28)";
      });
      btn.addEventListener("mouseleave", () => {
        btn.style.background = "rgba(79, 163, 255, 0.14)";
      });
      btn.addEventListener("click", (ev) => {
        ev.preventDefault();
        onClick();
        // Drop focus so subsequent space/enter keystrokes don't re-fire
        // this button (Space is the player's jump key during a run).
        btn.blur();
      });
      const main = document.createElement("span");
      main.textContent = label;
      main.style.fontWeight = "600";
      btn.appendChild(main);
      const sub = document.createElement("span");
      sub.textContent = sublabel;
      sub.style.opacity = "0.65";
      sub.style.fontSize = "10.5px";
      btn.appendChild(sub);
      return btn;
    };

    bar.appendChild(makeButton("🎲 Reroll layout", "F7 · same seed, new variant", devRerollLayout));
    const captureBtn = makeButton("📸 Capture snapshot", "F8 · save to admin lock UI", devCaptureSnapshot);
    captureBtn.id = "dev-toolbar-capture";
    bar.appendChild(captureBtn);
    const reloadBtn = makeButton("🔁 Reload snapshot", "F9 · re-hydrate captured", devReloadSnapshot);
    reloadBtn.id = "dev-toolbar-reload";
    bar.appendChild(reloadBtn);
    bar.appendChild(makeButton("🧪 Validate level", "scan for unreachable rows", devValidateLevel));
    bar.appendChild(
      makeButton(
        "✏ Edit level",
        "E · drag, place, edit properties",
        () => devEnterEditMode(),
      ),
    );

    // The standalone /admin.html link used to live here; the lock
    // workflow has moved into the in-game dashboard's Admin tab so
    // there's no separate page to deep-link to anymore.

    document.body.appendChild(bar);
    return bar;
  }

  function refreshDevToolbar() {
    const bar = ensureDevToolbar();
    // Hide the toolbar in edit mode — the palette + editor badge own
    // the right side of the screen there and the toolbar's actions
    // would visually overlap. Edit mode has its own snapshot button
    // on the badge so nothing's actually lost while editing.
    const visible = !!playerProfile.developerMode && !_editModeActive;
    bar.style.display = visible ? "flex" : "none";
    if (!visible) return;
    const reloadBtn = document.getElementById("dev-toolbar-reload");
    if (reloadBtn) {
      const hasSnap = !!window.__skySprintLastSnapshot;
      reloadBtn.disabled = !hasSnap;
      reloadBtn.style.opacity = hasSnap ? "1" : "0.5";
      reloadBtn.style.cursor = hasSnap ? "pointer" : "not-allowed";
    }
  }

  // ──────────────────────────────────────────────────────────────────────
  // Entity inspector (dev tool)
  // ──────────────────────────────────────────────────────────────────────
  // When activated, the next canvas click resolves to the topmost entity
  // (platform, hazard, assist, zone, sticky wall, zipline, enemy) under
  // the click point. Properties are surfaced in a floating panel; the
  // selected entity is highlighted with a fading outline overlay drawn
  // each frame from drawInspectorOverlay().

  let _inspectorPickActive = false;
  let _inspectorPicked = null; // { kind, entity, expiresAt }

  function _screenToWorld(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const localX = clientX - rect.left;
    const localY = clientY - rect.top;
    // Inverse of the resize() transform: world = (display − offset) / scale.
    const worldX = (localX - _renderOffsetX) / _renderScale;
    const worldY = localY / _renderScale + cameraY;
    return { x: worldX, y: worldY };
  }

  function _pickEntityAtWorld(wx, wy) {
    // Order matters: hazards / enemies first (small, on top of platforms),
    // then platforms, then zones (big background regions).
    for (const e of enemies) {
      const r = (e.radius || 12) + 2;
      if (Math.hypot(e.x - wx, e.y - wy) <= r) return { kind: "enemy", entity: e };
    }
    for (const h of hazards) {
      if (h.kind === "saw") {
        if (Math.hypot(h.x - wx, h.y - wy) <= (h.radius || 12) + 2) {
          return { kind: "hazard", entity: h };
        }
      } else if (h.kind === "laser") {
        const onLine = wy >= h.y - 6 && wy <= h.y + 6 && wx >= h.x1 && wx <= h.x2;
        if (onLine) return { kind: "hazard", entity: h };
      } else if (h.kind === "oscSpike") {
        if (
          wx >= h.x &&
          wx <= h.x + h.width &&
          wy >= h.y - h.height * 0.5 &&
          wy <= h.y + h.height * 0.5
        ) {
          return { kind: "hazard", entity: h };
        }
      } else if (h.kind === "firebar") {
        if (Math.hypot(h.x - wx, h.y - wy) <= (h.length || 80) + 12) {
          return { kind: "hazard", entity: h };
        }
      }
    }
    for (const a of assists) {
      const w = a.width || 32;
      if (Math.abs(a.x - wx) <= w * 0.6 && Math.abs(a.y - wy) <= 10) {
        return { kind: "assist", entity: a };
      }
    }
    for (const w of stickyWalls) {
      const halfW = (w.width || 16) * 0.5;
      const halfH = (w.height || 100) * 0.5;
      if (Math.abs(w.x - wx) <= halfW && Math.abs(w.y - wy) <= halfH) {
        return { kind: "stickyWall", entity: w };
      }
    }
    for (const p of platforms) {
      const halfW = (p.width || 100) * 0.5;
      // Platforms are ~6px tall lines; allow generous 12px vertical pick.
      if (Math.abs(p.x - wx) <= halfW && Math.abs(p.y - wy) <= 12) {
        return { kind: "platform", entity: p };
      }
    }
    for (const z of ziplines) {
      // Distance from point to segment (z.x1, z.y1) → (z.x2, z.y2)
      const ax = z.x2 - z.x1;
      const ay = z.y2 - z.y1;
      const len2 = ax * ax + ay * ay || 1;
      const t = Math.max(0, Math.min(1, ((wx - z.x1) * ax + (wy - z.y1) * ay) / len2));
      const cx = z.x1 + ax * t;
      const cy = z.y1 + ay * t;
      if (Math.hypot(cx - wx, cy - wy) <= 10) {
        return { kind: "zipline", entity: z };
      }
    }
    for (const z of zones) {
      if (
        wx >= z.x &&
        wx <= z.x + (z.width || 0) &&
        wy >= z.y &&
        wy <= z.y + (z.height || 0)
      ) {
        return { kind: "zone", entity: z };
      }
    }
    return null;
  }

  function _renderInspectorPanel(picked) {
    let panel = document.getElementById("dev-inspector-panel");
    if (!panel) {
      panel = document.createElement("div");
      panel.id = "dev-inspector-panel";
      Object.assign(panel.style, {
        position: "fixed",
        top: "3.6rem",
        left: "0.7rem",
        maxWidth: "20rem",
        padding: "0.65rem 0.85rem",
        background: "var(--color-surface-elevated, rgba(20,32,50,0.94))",
        border: "1px solid var(--color-info, #4fa3ff)",
        borderRadius: "var(--radius-md, 0.7rem)",
        color: "var(--color-text, #f3f8fc)",
        font: "12px/1.4 var(--font-ui, system-ui)",
        zIndex: "11",
        boxShadow: "var(--shadow-md, 0 6px 22px rgba(0,0,0,.4))",
      });
      document.body.appendChild(panel);
    }
    if (!picked) {
      panel.style.display = "none";
      return;
    }
    panel.style.display = "block";
    const { kind, entity } = picked;
    const rows = Object.entries(entity)
      .filter(([k]) => !["dx", "dy", "vx", "vy", "t", "phase"].includes(k))
      .slice(0, 14)
      .map(([k, v]) => {
        const value =
          typeof v === "number"
            ? Number.isInteger(v) ? String(v) : v.toFixed(2)
            : typeof v === "string"
              ? v
              : typeof v === "boolean"
                ? String(v)
                : JSON.stringify(v);
        return `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(value).slice(0, 64)}</dd>`;
      })
      .join("");
    panel.innerHTML = `
      <div style="display:flex;align-items:baseline;justify-content:space-between;
                  gap:.5rem;margin-bottom:.4rem">
        <strong style="font-size:.78rem;letter-spacing:.08em;text-transform:uppercase;
                       color:var(--color-info,#4fa3ff)">${kind}</strong>
        <button type="button" id="dev-inspector-close"
                style="background:transparent;border:0;color:inherit;
                       cursor:pointer;font-size:1.1rem;line-height:1;padding:0">×</button>
      </div>
      <dl style="display:grid;grid-template-columns:auto 1fr;gap:.18rem .65rem;
                 margin:0;font-size:.78rem">${rows}</dl>
      <div style="display:flex;gap:.4rem;margin-top:.55rem;
                  padding-top:.45rem;border-top:1px solid rgba(255,255,255,0.1)">
        <button type="button" id="dev-inspector-delete"
                style="font:inherit;font-size:.78rem;font-weight:600;
                       padding:.32rem .65rem;border-radius:999px;cursor:pointer;
                       border:1px solid rgba(255,107,107,0.45);
                       background:rgba(255,107,107,0.18);
                       color:var(--color-bad-soft,#ff9a8a)">
          🗑 Delete this entity
        </button>
        <button type="button" id="dev-inspector-recapture"
                style="font:inherit;font-size:.78rem;font-weight:600;
                       padding:.32rem .65rem;border-radius:999px;cursor:pointer;
                       border:1px solid rgba(79,163,255,0.45);
                       background:rgba(79,163,255,0.14);
                       color:var(--color-text,#f3f8fc)"
                title="F8: re-capture the live world after edits">
          📸 Re-capture
        </button>
      </div>
      <p style="margin:.45rem 0 0;font-size:.72rem;opacity:.62;line-height:1.35">
        Edits modify the live world only. Press <strong>📸 Re-capture</strong>
        (or F8) when satisfied, then 'Save current' in the Admin tab.
      </p>
    `;
    panel.querySelector("#dev-inspector-close").addEventListener("click", () => {
      _inspectorPicked = null;
      panel.style.display = "none";
    });
    panel.querySelector("#dev-inspector-delete").addEventListener("click", () => {
      _deletePickedEntity(picked);
      _inspectorPicked = null;
      panel.style.display = "none";
    });
    panel.querySelector("#dev-inspector-recapture").addEventListener("click", () => {
      devCaptureSnapshot();
    });
  }

  /**
   * Surgical edit: remove the picked entity from the live world arrays.
   * The capture mechanism (F8 / 📸 Re-capture) re-serializes the world
   * after the change, so the next 'Save current' captures the modified
   * level. Doesn't touch any saved library entry directly.
   */
  function _deletePickedEntity(picked) {
    if (!picked || !picked.entity) return;
    const { kind, entity } = picked;
    _removeEntityFromWorld(kind, entity);
    showDevToast(`🗑 Removed ${kind} — re-capture (F8) to save the change`);
  }

  function _removeEntityFromWorld(kind, entity) {
    const removeFrom = (arr) => {
      const idx = arr.indexOf(entity);
      if (idx >= 0) arr.splice(idx, 1);
    };
    if (kind === "platform") removeFrom(platforms);
    else if (kind === "hazard") removeFrom(hazards);
    else if (kind === "assist") removeFrom(assists);
    else if (kind === "stickyWall") removeFrom(stickyWalls);
    else if (kind === "zipline") removeFrom(ziplines);
    else if (kind === "zone") removeFrom(zones);
    else if (kind === "enemy") removeFrom(enemies);
  }

  // ──────────────────────────────────────────────────────────────────────
  // Edit mode — drag entities, place new ones, edit properties inline.
  // ──────────────────────────────────────────────────────────────────────
  // Toggled via window.SkySprintDev.editLevel() (Dev tab button) or by
  // pressing 'E' in dev mode. Sets gameState='edit' so update() skips
  // physics; the world stays frozen for editing. Mouse handlers on the
  // canvas pick up drag / placement; Esc / E exits.

  let _editModeActive = false;
  let _editorPriorState = "ready";          // restore on exit
  let _editorSelected = null;               // { kind, entity } or null
  let _editorDrag = null;                   // { kind, entity, offsetX, offsetY }
  let _editorPlacement = null;              // { kind, defaults } or null
  let _editorBadgeEl = null;
  let _editorPaletteEl = null;
  let _editorMouseWorld = { x: 0, y: 0 };   // last seen, for placement preview

  /**
   * Clamp the camera so it stays within the level's vertical extent —
   * a bit above the summit (finishLineY()) down to a bit below the
   * starting platforms. Without bounds an admin can scroll into
   * infinite empty space, which is disorienting and not useful.
   */
  function _clampEditorCamera() {
    const min = finishLineY() - 200;          // summit at top, with margin
    const max = 200;                           // start area at bottom of view
    if (cameraY < min) cameraY = min;
    if (cameraY > max) cameraY = max;
  }

  /** Update the badge's altitude readout — mirrors current cameraY. */
  function _refreshEditorBadgeAltitude() {
    const el = document.getElementById("editor-altitude");
    if (!el) return;
    // Centre of the visible viewport in metres (positive = up).
    const centreY = cameraY + viewportHeight * 0.5;
    el.textContent = `${pxToMeters(-centreY)}m`;
  }

  // Palette templates. Each entry produces a partial definition the
  // matching add* factory will fill out with defaults (id, originY, etc.).
  // 'kind' matches what _pickEntityAtWorld returns; 'subtype' is just a
  // human label for the palette button.
  // Editor palette.
  //
  // Each entry has:
  //   kind / subtype / label  — display + factory routing
  //   tip                     — short placement-rules string shown in the
  //                             button title and as a subline; helps the
  //                             user understand WHERE this thing belongs
  //                             before clicking.
  //   defaults                — base shape merged into the placed entity
  //   prepare(x, y, defaults) — optional final-shape builder that derives
  //                             cursor-anchored fields the runtime needs
  //                             (baseX for saws, x1/x2 for lasers,
  //                             platformId for platform-bound enemies, ...).
  //                             Without these, entities tick to NaN or
  //                             fall through the world the moment the
  //                             game loads — that was the source of the
  //                             "object disappears" / "falls instantly"
  //                             reports in dev mode.
  //
  // Surface variants for Ice / Conveyor are exposed as separate palette
  // entries so they're discoverable. The platform inspector still has
  // the surface dropdown for fine-tuning after placement.
  const EDITOR_PALETTE = [
    {
      kind: "platform", subtype: "static",  label: "Static",
      tip: "Solid block. Walk on top.",
      defaults: { width: 160, type: "static", surface: "normal" },
    },
    {
      kind: "platform", subtype: "oneway",  label: "One-way",
      tip: "Jump up through it; land on top. Press Down to drop through.",
      defaults: { width: 140, type: "oneway", surface: "normal" },
    },
    {
      kind: "platform", subtype: "moving",  label: "Moving",
      tip: "Oscillates horizontally around placement point.",
      defaults: { width: 140, type: "moving", surface: "normal", moveAmp: 60, moveSpeed: 1.2 },
    },
    {
      kind: "platform", subtype: "crumbly", label: "Crumbly",
      tip: "Falls a moment after the player lands on it.",
      defaults: { width: 130, type: "crumbly", surface: "normal" },
    },
    {
      kind: "platform", subtype: "blink",   label: "Blink",
      tip: "Fades in/out on a timer. Solid only when visible.",
      defaults: { width: 130, type: "blink", surface: "normal", blinkCycle: 2.5, blinkVisibleDuration: 1.5 },
    },
    {
      kind: "platform", subtype: "ice",     label: "Ice path",
      tip: "Slippery surface — momentum carries through landings.",
      defaults: { width: 160, type: "static", surface: "ice" },
    },
    {
      kind: "platform", subtype: "conveyorR", label: "Conveyor →",
      tip: "Pushes the player rightward while standing on it.",
      defaults: { width: 160, type: "static", surface: "conveyorR" },
    },
    {
      kind: "platform", subtype: "conveyorL", label: "Conveyor ←",
      tip: "Pushes the player leftward while standing on it.",
      defaults: { width: 160, type: "static", surface: "conveyorL" },
    },
    {
      kind: "hazard",   subtype: "saw",     label: "Saw",
      tip: "Spinning blade. Oscillates horizontally around placement point.",
      defaults: { kind: "saw", radius: 13, moveAmp: 60, moveSpeed: 1.4 },
      // Runtime computes x = baseX + sin(t * speed) * amp every tick — without
      // baseX, x tics to NaN on the first frame and the saw vanishes.
      prepare: (x, y, d) => ({ ...d, x, y, baseX: x, t: 0 }),
    },
    {
      kind: "hazard",   subtype: "laser",   label: "Laser",
      tip: "Horizontal beam. Width centered on placement point (~200 px).",
      defaults: { kind: "laser", warnDuration: 0.9, activeDuration: 0.55, cooldownDuration: 0.95, thickness: 6 },
      // Renderer uses x1/x2 (not x). Hardcoded 0..200 defaults always drew
      // the laser at world x=0..200 regardless of click — derive from cursor.
      prepare: (x, y, d) => ({ ...d, x, y, x1: x - 100, x2: x + 100, t: 0 }),
    },
    {
      kind: "hazard",   subtype: "oscSpike",label: "Spikes",
      tip: "Spike cluster that bobs up/down around placement point.",
      defaults: { kind: "oscSpike", amp: 30, speed: 1.6, width: 48, height: 24 },
      // Same NaN trap as saw, but on the y axis (y = baseY + sin*amp).
      prepare: (x, y, d) => ({ ...d, x, y, baseY: y, t: 0 }),
    },
    {
      kind: "hazard",   subtype: "firebar", label: "Firebar",
      tip: "Rotating bar of fire. Length & spin set on the entity.",
      defaults: { kind: "firebar", length: 80, thickness: 11, rotSpeed: 1.6 },
      prepare: (x, y, d) => ({ ...d, x, y, angle: 0 }),
    },
    {
      kind: "assist",   subtype: "spring",  label: "Spring",
      tip: "Boost pad — bounces the player straight up.",
      defaults: { type: "spring", width: 34 },
    },
    {
      kind: "assist",   subtype: "bounce",  label: "Bounce",
      tip: "Angled pad — bounces player in the direction it's tilted.",
      defaults: { type: "bounce", width: 34, direction: 1 },
    },
    {
      kind: "assist",   subtype: "launcher",label: "Launcher",
      tip: "Big launch pad — high arc in its facing direction.",
      defaults: { type: "launcher", width: 36, direction: 1 },
    },
    {
      kind: "stickyWall",subtype:"wall",    label: "Sticky wall",
      tip: "Wall the player can cling to. Vertical orientation.",
      defaults:{ width: 16, height: 140 },
    },
    {
      kind: "zipline",  subtype: "zipline", label: "Zipline",
      tip: "Diagonal cable. Drag endpoints to change angle/length.",
      defaults: { speed: 320 },
      // Ziplines have endpoints, not a center. Default to a 200-px slope
      // descending right; user can drag either end to retune.
      prepare: (x, y, d) => ({ ...d, x1: x, y1: y, x2: x + 200, y2: y - 80 }),
    },
    {
      kind: "zone",     subtype: "wind",    label: "Wind zone",
      tip: "Region applying constant force. Default = upward gust.",
      defaults: { type: "wind", width: 150, height: 100, fx: 0, fy: -200 },
    },
    {
      kind: "zone",     subtype: "lowgrav", label: "Low-grav",
      tip: "Region with reduced gravity (default 60%).",
      defaults: { type: "lowgrav", width: 160, height: 110, gravityScale: 0.6 },
    },
    {
      kind: "enemy",    subtype: "patroller",label:"Patroller",
      tip: "Walks back-and-forth. PLACE ON A PLATFORM (auto-binds to nearest).",
      defaults: { kind: "patroller", radius: 12, dir: 1, speed: 100 },
      // No platformId → getPlatformById returns null → enemy falls forever.
      // Auto-bind to the platform under the cursor so placement "just works".
      // NOTE: this prepare() (and the jumper / shooter ones below) reference
      // _findPlatformUnderCursor at construction time. That helper is
      // hoisted because it's a function declaration; if anyone refactors
      // it to a const arrow, the palette will break at module load with
      // a TDZ error. Keep _findPlatformUnderCursor as a `function` decl.
      prepare: (x, y, d) => {
        const host = _findPlatformUnderCursor(x, y);
        if (!host) return null; // signals "couldn't place — show toast"
        return { ...d, x: host.x, y: host.y - (d.radius || 12), platformId: host.id, originY: host.y - (d.radius || 12) };
      },
    },
    {
      kind: "enemy",    subtype: "jumper",  label: "Jumper",
      tip: "Bounces in place. PLACE ON A PLATFORM (auto-binds to nearest).",
      defaults: { kind: "jumper", radius: 11, vx: 0, vy: 0, jumpTimer: 0.8, jumpInterval: 1.4, airborne: false, jumpScale: 1 },
      prepare: (x, y, d) => {
        const host = _findPlatformUnderCursor(x, y);
        if (!host) return null;
        return { ...d, x: host.x, y: host.y - (d.radius || 11), platformId: host.id, originY: host.y - (d.radius || 11) };
      },
    },
    {
      kind: "enemy",    subtype: "shooter", label: "Shooter",
      tip: "Stationary; fires at player. PLACE ON A PLATFORM.",
      defaults: { kind: "shooter", radius: 11, cooldown: 1.5, interval: 2.6, chargeTime: 0.55 },
      prepare: (x, y, d) => {
        const host = _findPlatformUnderCursor(x, y);
        if (!host) return null;
        return { ...d, x: host.x, y: host.y - (d.radius || 11), platformId: host.id, originY: host.y - (d.radius || 11) };
      },
    },
    {
      kind: "enemy",    subtype: "chaser",  label: "Chaser",
      tip: "Free-floating; pursues the player. Place anywhere in the air.",
      defaults: { kind: "chaser", radius: 12, vx: 0, vy: 0 },
      prepare: (x, y, d) => ({ ...d, x, y, originY: y }),
    },
  ];

  function _editorFactoryFor(kind) {
    if (kind === "platform") return addPlatform;
    if (kind === "hazard") return addHazard;
    if (kind === "assist") return addAssist;
    if (kind === "zone") return addZone;
    if (kind === "stickyWall") return addStickyWall;
    if (kind === "zipline") return addZipline;
    if (kind === "enemy") return addEnemy;
    return null;
  }

  function devEnterEditMode() {
    if (!playerProfile.developerMode) return;
    if (_editModeActive) return;
    _editModeActive = true;
    _editorPriorState = gameState;
    gameState = "edit";
    hideOverlay();
    hideCountdown();
    _editorEnsureBadge();
    _editorEnsurePalette();
    _editorBadgeEl.style.display = "flex";
    _editorPaletteEl.style.display = "block";
    canvas.style.cursor = "crosshair";
    refreshDevToolbar();          // hide it; it overlaps the palette
    _refreshEditorBadgeAltitude();
    // Hide the bottom controls strip in edit mode — its 'Move: A/D'
    // hint conflicts with the editor's 'WASD = pan' rebinding.
    const controlsEl = document.querySelector(".controls");
    if (controlsEl) controlsEl.style.display = "none";
    showDevToast("✏ Edit mode — WASD pans, scroll wheel scrolls, drag entities, Esc to exit");
  }

  function devExitEditMode() {
    if (!_editModeActive) return;
    _editModeActive = false;
    _editorSelected = null;
    _editorDrag = null;
    _editorPlacement = null;
    if (_editorBadgeEl) _editorBadgeEl.style.display = "none";
    if (_editorPaletteEl) _editorPaletteEl.style.display = "none";
    canvas.style.cursor = "";
    // Restore previous state, but treat 'edit' itself as a no-op so we
    // don't loop. If the user came from 'running' we still drop back to
    // 'ready' so the timer doesn't try to resume.
    gameState = _editorPriorState === "running" || _editorPriorState === "edit"
      ? "ready"
      : _editorPriorState;
    _hideInspector();
    refreshDevToolbar();          // bring the toolbar back
    const controlsEl = document.querySelector(".controls");
    if (controlsEl) controlsEl.style.display = "";
    showDevToast("✏ Edit mode exited");
  }

  function _hideInspector() {
    const panel = document.getElementById("dev-inspector-panel");
    if (panel) panel.style.display = "none";
    _inspectorPicked = null;
  }

  function _editorEnsureBadge() {
    if (_editorBadgeEl) return _editorBadgeEl;
    const bar = document.createElement("div");
    bar.id = "editor-badge";
    Object.assign(bar.style, {
      position: "fixed",
      top: "0.7rem",
      left: "50%",
      transform: "translateX(-50%)",
      padding: "0.45rem 0.85rem",
      background: "rgba(79, 163, 255, 0.95)",
      color: "#0d1d33",
      borderRadius: "999px",
      font: "700 13px/1.2 system-ui, -apple-system, 'Segoe UI', sans-serif",
      letterSpacing: "0.04em",
      zIndex: "12",
      display: "none",
      alignItems: "center",
      gap: "0.7rem",
      boxShadow: "0 4px 14px rgba(0,0,0,0.4)",
    });
    bar.innerHTML = `
      <span>✏ EDIT MODE</span>
      <span id="editor-altitude"
            style="font:inherit;font-size:11px;font-weight:600;opacity:.78"
            title="Centre of viewport altitude">—</span>
      <button type="button" id="editor-fit"
              style="font:inherit;font-size:11px;padding:0.18rem 0.55rem;
                     border-radius:999px;border:1px solid rgba(13,29,51,0.45);
                     background:rgba(255,255,255,0.32);color:#0d1d33;
                     cursor:pointer"
              title="Jump camera to start of level">⤓ Start</button>
      <button type="button" id="editor-fit-summit"
              style="font:inherit;font-size:11px;padding:0.18rem 0.55rem;
                     border-radius:999px;border:1px solid rgba(13,29,51,0.45);
                     background:rgba(255,255,255,0.32);color:#0d1d33;
                     cursor:pointer"
              title="Jump camera to summit">⤒ Summit</button>
      <button type="button" id="editor-exit"
              style="font:inherit;font-size:11px;padding:0.18rem 0.55rem;
                     border-radius:999px;border:1px solid rgba(13,29,51,0.45);
                     background:rgba(255,255,255,0.32);color:#0d1d33;
                     cursor:pointer">Exit (Esc)</button>
      <button type="button" id="editor-recapture"
              style="font:inherit;font-size:11px;padding:0.18rem 0.55rem;
                     border-radius:999px;border:1px solid rgba(13,29,51,0.45);
                     background:rgba(255,255,255,0.32);color:#0d1d33;
                     cursor:pointer" title="📸 capture to localStorage (still useful for the dashboard's Save form)">📸 Capture</button>
      <button type="button" id="editor-save-library"
              style="font:inherit;font-size:11px;font-weight:700;padding:0.22rem 0.7rem;
                     border-radius:999px;border:1px solid rgba(13,29,51,0.55);
                     background:rgba(255,225,140,0.95);color:#0d1d33;
                     cursor:pointer" title="Save the current edited world to the Level Library (admin only)">💾 Save to Library…</button>
    `;
    document.body.appendChild(bar);
    bar.querySelector("#editor-exit").addEventListener("click", devExitEditMode);
    bar.querySelector("#editor-recapture").addEventListener("click", () => {
      devCaptureSnapshot();
    });
    bar.querySelector("#editor-save-library").addEventListener("click", () => {
      devSaveToLibrary();
    });
    bar.querySelector("#editor-fit").addEventListener("click", () => {
      // Camera positioned so the start area is in the lower half of the
      // viewport (matches the gameplay camera's 62% look-up framing).
      cameraY = 134 - viewportHeight * 0.62;
      _clampEditorCamera();
      _refreshEditorBadgeAltitude();
    });
    bar.querySelector("#editor-fit-summit").addEventListener("click", () => {
      // Summit visible in the upper portion of the viewport.
      cameraY = finishLineY() - viewportHeight * 0.25;
      _clampEditorCamera();
      _refreshEditorBadgeAltitude();
    });
    _editorBadgeEl = bar;
    return bar;
  }

  function _editorEnsurePalette() {
    if (_editorPaletteEl) return _editorPaletteEl;
    const panel = document.createElement("div");
    panel.id = "editor-palette";
    Object.assign(panel.style, {
      position: "fixed",
      right: "0.7rem",
      top: "3.6rem",
      bottom: "5.5rem",
      width: "12.5rem",
      padding: "0.6rem",
      background: "rgba(20, 32, 50, 0.94)",
      border: "1px solid rgba(79, 163, 255, 0.45)",
      borderRadius: "0.7rem",
      color: "#f3f8fc",
      font: "12px/1.3 system-ui, -apple-system, 'Segoe UI', sans-serif",
      zIndex: "12",
      display: "none",
      overflow: "auto",
      boxShadow: "0 6px 22px rgba(0,0,0,0.45)",
    });
    panel.innerHTML = `
      <div style="font-weight:700;letter-spacing:.06em;text-transform:uppercase;
                  font-size:11px;color:#8eb4d6;margin-bottom:.5rem">Place</div>
      <div id="editor-palette-list" style="display:grid;gap:.32rem"></div>
      <div id="editor-placement-hint" style="margin-top:.6rem;font-size:11px;
           opacity:.66;line-height:1.35;display:none">
        Click on the canvas to place. Esc to cancel.
      </div>
    `;
    document.body.appendChild(panel);
    const list = panel.querySelector("#editor-palette-list");
    EDITOR_PALETTE.forEach((entry, i) => {
      const btn = document.createElement("button");
      btn.type = "button";
      Object.assign(btn.style, {
        font: "inherit",
        fontSize: "12px",
        textAlign: "left",
        padding: "0.4rem 0.55rem",
        borderRadius: "0.4rem",
        border: "1px solid rgba(79, 163, 255, 0.35)",
        background: "rgba(79, 163, 255, 0.12)",
        color: "inherit",
        cursor: "pointer",
        display: "grid",
        gap: "0.12rem",
        lineHeight: "1.25",
      });
      // Two-line button: bold label + dim placement-rule hint, plus
      // the same hint as the title attribute so hover tooltips work
      // for users who'd rather not read the inline subline.
      const tip = entry.tip || "";
      btn.innerHTML = `
        <span style="font-weight:700">${entry.label}
          <span style="font-weight:400;opacity:.55;font-size:10px">
            · ${entry.kind}</span>
        </span>
        ${tip ? `<span style="opacity:.62;font-size:10.5px">${tip}</span>` : ""}
      `;
      if (tip) btn.title = tip;
      btn.dataset.paletteIdx = String(i);
      btn.addEventListener("click", () => {
        _editorPlacement = entry;
        panel.querySelector("#editor-placement-hint").style.display = "block";
        canvas.style.cursor = "copy";
        showDevToast(`✏ Place: ${entry.label} — click on canvas`);
      });
      list.appendChild(btn);
    });
    _editorPaletteEl = panel;
    return panel;
  }

  // ── Drawing: persistent outline on selected + ghost on placement ─────

  function drawEditorOverlay() {
    if (!_editModeActive) return;
    ctx.save();
    ctx.translate(0, -cameraY);

    // Selection ring
    if (_editorSelected) {
      const { kind, entity } = _editorSelected;
      ctx.strokeStyle = "rgba(255, 218, 102, 0.95)";
      ctx.lineWidth = 2.5;
      _strokeEntityBounds(kind, entity);
    }
    // Drag ghost (during active drag, draw a guide rectangle)
    if (_editorDrag) {
      ctx.strokeStyle = "rgba(79, 163, 255, 0.95)";
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 2;
      _strokeEntityBounds(_editorDrag.kind, _editorDrag.entity);
      ctx.setLineDash([]);
    }
    // Placement preview (ghost at cursor world coords)
    if (_editorPlacement) {
      const { kind, defaults } = _editorPlacement;
      ctx.fillStyle = "rgba(79, 163, 255, 0.4)";
      ctx.strokeStyle = "rgba(79, 163, 255, 0.9)";
      ctx.lineWidth = 1.5;
      const wx = _editorMouseWorld.x;
      const wy = _editorMouseWorld.y;
      if (kind === "platform") {
        const w = defaults.width || 140;
        ctx.fillRect(wx - w * 0.5, wy - 7, w, 14);
        ctx.strokeRect(wx - w * 0.5, wy - 7, w, 14);
      } else if (kind === "hazard" && defaults.kind === "saw") {
        ctx.beginPath();
        ctx.arc(wx, wy, defaults.radius || 13, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else if (kind === "hazard" && defaults.kind === "laser") {
        // Horizontal beam centred on cursor (matches the prepare()
        // override: x1 = wx - 100, x2 = wx + 100).
        ctx.beginPath();
        ctx.moveTo(wx - 100, wy);
        ctx.lineTo(wx + 100, wy);
        ctx.lineWidth = (defaults.thickness || 6);
        ctx.stroke();
      } else if (kind === "hazard" && defaults.kind === "firebar") {
        // Diameter circle showing rotation extent.
        const len = defaults.length || 80;
        ctx.beginPath();
        ctx.arc(wx, wy, len, 0, Math.PI * 2);
        ctx.stroke();
      } else if (kind === "zone") {
        const w = defaults.width || 150;
        const h = defaults.height || 100;
        ctx.fillRect(wx, wy, w, h);
        ctx.strokeRect(wx, wy, w, h);
      } else if (kind === "stickyWall") {
        const w = defaults.width || 16;
        const h = defaults.height || 140;
        ctx.fillRect(wx - w * 0.5, wy - h * 0.5, w, h);
        ctx.strokeRect(wx - w * 0.5, wy - h * 0.5, w, h);
      } else if (kind === "zipline") {
        // Same default slope used by the prepare() function so the
        // ghost matches what gets placed: 200 px right + 80 up.
        ctx.beginPath();
        ctx.moveTo(wx, wy);
        ctx.lineTo(wx + 200, wy - 80);
        ctx.lineWidth = 2;
        ctx.stroke();
      } else {
        const r = defaults.radius || 14;
        ctx.beginPath();
        ctx.arc(wx, wy, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  function _strokeEntityBounds(kind, entity) {
    if (kind === "platform") {
      const w = entity.width || 100;
      ctx.strokeRect(entity.x - w * 0.5 - 3, entity.y - 3, w + 6, 14 + 6);
    } else if (kind === "zone") {
      ctx.strokeRect(entity.x - 3, entity.y - 3,
        (entity.width || 0) + 6, (entity.height || 0) + 6);
    } else if (kind === "stickyWall") {
      const w = entity.width || 16;
      const h = entity.height || 100;
      ctx.strokeRect(entity.x - w * 0.5 - 3, entity.y - h * 0.5 - 3, w + 6, h + 6);
    } else if (kind === "zipline") {
      ctx.beginPath();
      ctx.moveTo(entity.x1, entity.y1);
      ctx.lineTo(entity.x2, entity.y2);
      ctx.stroke();
    } else {
      const r = (entity.radius || entity.width * 0.5 || 16) + 4;
      ctx.beginPath();
      ctx.arc(entity.x, entity.y, r, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // ── Mouse handlers (delegate from existing canvas listener) ──────────

  function _editorOnMouseDown(event) {
    if (!_editModeActive) return false;
    const { x, y } = _screenToWorld(event.clientX, event.clientY);
    _editorMouseWorld = { x, y };

    // Placement first — if armed, the click places the entity.
    if (_editorPlacement) {
      _editorPlaceAtCursor(x, y);
      return true;
    }
    // Otherwise: pick at cursor → start drag
    const picked = _pickEntityAtWorld(x, y);
    if (picked) {
      _editorSelected = picked;
      _editorDrag = {
        kind: picked.kind,
        entity: picked.entity,
        offsetX: (picked.entity.x ?? 0) - x,
        offsetY: (picked.entity.y ?? 0) - y,
      };
      _renderInspectorPanelEditable(picked);
    } else {
      // Clicked empty space — deselect
      _editorSelected = null;
      _hideInspector();
    }
    return true;
  }

  function _editorOnMouseMove(event) {
    if (!_editModeActive) return;
    const { x, y } = _screenToWorld(event.clientX, event.clientY);
    _editorMouseWorld = { x, y };
    if (!_editorDrag) return;
    const e = _editorDrag.entity;
    if (_editorDrag.kind === "zipline") {
      // Move both endpoints by the same delta — keeps zipline shape.
      const cx = (e.x1 + e.x2) * 0.5;
      const cy = (e.y1 + e.y2) * 0.5;
      const dx = (x + _editorDrag.offsetX) - cx;
      const dy = (y + _editorDrag.offsetY) - cy;
      e.x1 += dx; e.x2 += dx;
      e.y1 += dy; e.y2 += dy;
    } else {
      e.x = x + _editorDrag.offsetX;
      e.y = y + _editorDrag.offsetY;
      // Keep originX/originY in sync so moving platforms swing around the
      // new position rather than snapping back to spawn.
      if ("originX" in e) e.originX = e.x;
      if ("originY" in e) e.originY = e.y;
      if ("baseX" in e) e.baseX = e.x;
    }
    // Re-render inspector x/y values live during drag.
    if (_editorSelected && _editorSelected.entity === e) {
      _refreshInspectorXY(e);
    }
  }

  function _editorOnMouseUp() {
    if (!_editModeActive) return;
    _editorDrag = null;
  }

  function _findPlatformUnderCursor(x, y) {
    // Used by enemy placement to auto-bind the patroller / jumper /
    // shooter to a host platform — without a platformId they fall
    // forever, which was the source of "the enemy fell instantly"
    // reports. Strategy: prefer the platform whose top surface (at p.y)
    // is just below the cursor (within 80 px), with cursor.x inside the
    // platform's horizontal extent. If no such "below" platform exists,
    // fall back to the closest platform by raw distance so a slightly
    // off-by-a-pixel click still binds to the obvious candidate.
    let best = null;
    let bestDy = Infinity;
    for (const p of platforms) {
      const halfW = (p.width || 100) * 0.5;
      if (Math.abs(p.x - x) > halfW + 8) continue;
      const dy = p.y - y;
      if (dy >= -8 && dy <= 80 && dy < bestDy) {
        bestDy = dy;
        best = p;
      }
    }
    if (best) return best;
    // Fallback — closest platform by absolute distance (capped at 120 px).
    let fallback = null;
    let fallbackDist = 120;
    for (const p of platforms) {
      const halfW = (p.width || 100) * 0.5;
      const dx = Math.max(0, Math.abs(p.x - x) - halfW);
      const dy = Math.abs(p.y - y);
      const d = Math.hypot(dx, dy);
      if (d < fallbackDist) {
        fallback = p;
        fallbackDist = d;
      }
    }
    return fallback;
  }

  function _editorPlaceAtCursor(x, y) {
    const entry = _editorPlacement;
    const { kind, defaults, label, prepare } = entry;
    const factory = _editorFactoryFor(kind);
    if (!factory) {
      showDevToast(`✏ Don't know how to place ${kind}`);
      _editorPlacement = null;
      return;
    }

    // Per-entry prepare() builds the cursor-anchored definition so each
    // entity type can fill in fields the runtime requires (baseX for
    // saws, x1/x2 for lasers, platformId for platform-bound enemies).
    // Returning null from prepare signals an unmet placement rule —
    // surface it via toast and abort instead of dropping a broken entity.
    let definition;
    if (typeof prepare === "function") {
      definition = prepare(x, y, defaults);
      if (!definition) {
        showDevToast(
          `✏ Couldn't place ${label} — needs a platform underneath. ` +
          "Place a platform first, then try again."
        );
        return;
      }
    } else {
      definition = { x, y, ...defaults };
    }

    const created = factory(definition);
    _editorSelected = { kind, entity: created };
    _editorPlacement = null;
    if (_editorPaletteEl) {
      const hint = _editorPaletteEl.querySelector("#editor-placement-hint");
      if (hint) hint.style.display = "none";
    }
    canvas.style.cursor = "crosshair";
    _renderInspectorPanelEditable({ kind, entity: created });
    showDevToast(`✏ Placed ${label || kind}`);
  }

  // ── Editable inspector — renders a form with live-applied number fields ──

  function _refreshInspectorXY(entity) {
    const panel = document.getElementById("dev-inspector-panel");
    if (!panel) return;
    const xInput = panel.querySelector('[data-prop="x"]');
    const yInput = panel.querySelector('[data-prop="y"]');
    if (xInput && document.activeElement !== xInput) xInput.value = entity.x?.toFixed?.(1) ?? entity.x;
    if (yInput && document.activeElement !== yInput) yInput.value = entity.y?.toFixed?.(1) ?? entity.y;
  }

  // Properties exposed for editing per kind. Keeps the form compact and
  // avoids exposing internal state (t, phase, dx, vy, etc.) the editor
  // shouldn't be touching directly.
  const EDITABLE_PROPS = {
    platform: [
      { key: "x", label: "x", type: "number", step: 1 },
      { key: "y", label: "y", type: "number", step: 1 },
      { key: "width", label: "width", type: "number", step: 2, min: 40 },
      { key: "type", label: "type", type: "select",
        options: ["static", "oneway", "moving", "crumbly", "blink"] },
      { key: "surface", label: "surface", type: "select",
        options: ["normal", "ice", "conveyorL", "conveyorR"] },
      { key: "moveAmp", label: "moveAmp", type: "number", step: 1, min: 0 },
      { key: "moveSpeed", label: "moveSpeed", type: "number", step: 0.05, min: 0 },
    ],
    hazard: [
      { key: "x", label: "x", type: "number", step: 1 },
      { key: "y", label: "y", type: "number", step: 1 },
      { key: "radius", label: "radius (saw)", type: "number", step: 1, min: 4 },
      { key: "moveAmp", label: "moveAmp (saw)", type: "number", step: 1, min: 0 },
      { key: "moveSpeed", label: "moveSpeed (saw)", type: "number", step: 0.05, min: 0 },
      // Laser — beam endpoints (rendered, not the hazard.x).
      { key: "x1", label: "x1 (laser)", type: "number", step: 1 },
      { key: "x2", label: "x2 (laser)", type: "number", step: 1 },
      { key: "thickness", label: "thickness (laser/firebar)", type: "number", step: 1, min: 1 },
      { key: "warnDuration", label: "warn (laser)", type: "number", step: 0.05, min: 0 },
      { key: "activeDuration", label: "active (laser)", type: "number", step: 0.05, min: 0 },
      { key: "cooldownDuration", label: "cooldown (laser)", type: "number", step: 0.05, min: 0 },
      // OscSpike — bobbing spike cluster.
      { key: "amp", label: "amp (spikes)", type: "number", step: 1, min: 0 },
      { key: "speed", label: "speed (spikes)", type: "number", step: 0.05, min: 0 },
      { key: "width", label: "width (spikes)", type: "number", step: 1, min: 8 },
      { key: "height", label: "height (spikes)", type: "number", step: 1, min: 8 },
      // Firebar — rotating bar.
      { key: "length", label: "length (firebar)", type: "number", step: 2, min: 20 },
      { key: "rotSpeed", label: "rotSpeed (firebar)", type: "number", step: 0.1 },
    ],
    assist: [
      { key: "x", label: "x", type: "number", step: 1 },
      { key: "y", label: "y", type: "number", step: 1 },
      { key: "width", label: "width", type: "number", step: 1, min: 12 },
      { key: "direction", label: "direction (-1/1)", type: "number", step: 2, min: -1, max: 1 },
    ],
    zone: [
      { key: "x", label: "x", type: "number", step: 1 },
      { key: "y", label: "y", type: "number", step: 1 },
      { key: "width", label: "width", type: "number", step: 2, min: 40 },
      { key: "height", label: "height", type: "number", step: 2, min: 40 },
      { key: "fx", label: "fx (wind only)", type: "number", step: 5 },
      { key: "fy", label: "fy (wind only)", type: "number", step: 5 },
      { key: "gravityScale", label: "gravity (lowgrav)", type: "number", step: 0.05, min: 0.1, max: 1 },
    ],
    stickyWall: [
      { key: "x", label: "x", type: "number", step: 1 },
      { key: "y", label: "y", type: "number", step: 1 },
      { key: "width", label: "width", type: "number", step: 1, min: 8 },
      { key: "height", label: "height", type: "number", step: 2, min: 30 },
    ],
    zipline: [
      { key: "x1", label: "x1", type: "number", step: 1 },
      { key: "y1", label: "y1", type: "number", step: 1 },
      { key: "x2", label: "x2", type: "number", step: 1 },
      { key: "y2", label: "y2", type: "number", step: 1 },
      { key: "speed", label: "speed", type: "number", step: 10, min: 100 },
    ],
    enemy: [
      { key: "x", label: "x", type: "number", step: 1 },
      { key: "y", label: "y", type: "number", step: 1 },
      { key: "radius", label: "radius", type: "number", step: 1, min: 6 },
      // Patroller motion.
      { key: "speed", label: "speed (patroller)", type: "number", step: 5, min: 0 },
      { key: "dir", label: "dir (-1/1, patroller)", type: "number", step: 2, min: -1, max: 1 },
      // Jumper cadence.
      { key: "jumpInterval", label: "jumpInterval (jumper)", type: "number", step: 0.1, min: 0.2 },
      // Shooter cadence.
      { key: "interval", label: "interval (shooter)", type: "number", step: 0.1, min: 0.5 },
      { key: "chargeTime", label: "chargeTime (shooter)", type: "number", step: 0.05, min: 0.1 },
    ],
  };

  function _renderInspectorPanelEditable(picked) {
    let panel = document.getElementById("dev-inspector-panel");
    if (!panel) {
      // Reuse the same element the read-only inspector uses; ensure it
      // exists by calling the render once with the picked entity, then
      // we override its content with the editable form.
      _renderInspectorPanel(picked);
      panel = document.getElementById("dev-inspector-panel");
      if (!panel) return;
    }
    panel.style.display = "block";
    const { kind, entity } = picked;
    const allFields = EDITABLE_PROPS[kind] || [];
    // Hide fields that don't apply to this specific entity. Hazard /
    // enemy props are pooled per kind (saws share EDITABLE_PROPS.hazard
    // with lasers / firebars / spikes), so without a filter a placed
    // saw would render empty inputs for x1/x2/length/etc. Heuristic:
    // any field whose label hints at a sub-type via "(name)" only
    // appears when the entity actually owns that property.
    const fields = allFields.filter((f) => {
      const subtypeMatch = /\(([^)]+)\)/.test(f.label || "");
      if (!subtypeMatch) return true;
      const value = entity[f.key];
      return typeof value === "number" || typeof value === "string";
    });
    const fieldRows = fields.map((f) => {
      const current = entity[f.key];
      if (f.type === "select") {
        const opts = f.options
          .map((o) => `<option value="${o}" ${o === current ? "selected" : ""}>${o}</option>`)
          .join("");
        return `
          <label style="display:contents">
            <span style="opacity:.7;align-self:center">${f.label}</span>
            <select data-prop="${f.key}" style="font:inherit;font-size:.78rem;
                    padding:.18rem;border-radius:.32rem;
                    background:rgba(7,32,58,.5);color:inherit;
                    border:1px solid rgba(255,255,255,.18)">${opts}</select>
          </label>
        `;
      }
      const val = typeof current === "number" ? current : "";
      const min = f.min != null ? `min="${f.min}"` : "";
      const max = f.max != null ? `max="${f.max}"` : "";
      return `
        <label style="display:contents">
          <span style="opacity:.7;align-self:center">${f.label}</span>
          <input type="number" data-prop="${f.key}" value="${val}"
                 step="${f.step ?? 1}" ${min} ${max}
                 style="font:inherit;font-size:.78rem;padding:.18rem .32rem;
                        border-radius:.32rem;background:rgba(7,32,58,.5);
                        color:inherit;border:1px solid rgba(255,255,255,.18);
                        width:100%;font-variant-numeric:tabular-nums" />
        </label>
      `;
    }).join("");
    panel.innerHTML = `
      <div style="display:flex;align-items:baseline;justify-content:space-between;
                  gap:.5rem;margin-bottom:.4rem">
        <strong style="font-size:.78rem;letter-spacing:.08em;text-transform:uppercase;
                       color:var(--color-info,#4fa3ff)">${kind} · #${entity.id ?? "?"}</strong>
        <button type="button" id="dev-inspector-close"
                style="background:transparent;border:0;color:inherit;
                       cursor:pointer;font-size:1.1rem;line-height:1;padding:0">×</button>
      </div>
      <div style="display:grid;grid-template-columns:auto 1fr;gap:.22rem .55rem;
                  font-size:.78rem">
        ${fieldRows || '<span style="opacity:.5;grid-column:1/-1">No editable fields for this kind</span>'}
      </div>
      <div style="display:flex;gap:.4rem;margin-top:.55rem;
                  padding-top:.45rem;border-top:1px solid rgba(255,255,255,0.1)">
        <button type="button" id="dev-inspector-delete"
                style="font:inherit;font-size:.78rem;font-weight:600;
                       padding:.32rem .65rem;border-radius:999px;cursor:pointer;
                       border:1px solid rgba(255,107,107,0.45);
                       background:rgba(255,107,107,0.18);
                       color:var(--color-bad-soft,#ff9a8a)">
          🗑 Delete
        </button>
      </div>
    `;
    panel.querySelector("#dev-inspector-close").addEventListener("click", () => {
      _editorSelected = null;
      panel.style.display = "none";
    });
    panel.querySelector("#dev-inspector-delete").addEventListener("click", () => {
      _removeEntityFromWorld(kind, entity);
      _editorSelected = null;
      panel.style.display = "none";
    });
    panel.querySelectorAll("[data-prop]").forEach((input) => {
      input.addEventListener("input", () => {
        const key = input.getAttribute("data-prop");
        const raw = input.value;
        const next = input.tagName === "SELECT" ? raw : Number(raw);
        if (input.tagName !== "SELECT" && !Number.isFinite(next)) return;
        entity[key] = next;
        if (key === "x" && "originX" in entity) entity.originX = next;
        if (key === "x" && "baseX" in entity) entity.baseX = next;
        if (key === "y" && "originY" in entity) entity.originY = next;
      });
    });
  }

  function devStartInspect() {
    if (!playerProfile.developerMode) return;
    _inspectorPickActive = true;
    showDevToast("🔍 Click any entity to inspect");
  }

  function _onCanvasClickInspect(event) {
    if (!_inspectorPickActive) return;
    _inspectorPickActive = false;
    const { x, y } = _screenToWorld(event.clientX, event.clientY);
    const picked = _pickEntityAtWorld(x, y);
    _inspectorPicked = picked
      ? { ...picked, expiresAt: performance.now() + 4500 }
      : null;
    _renderInspectorPanel(picked);
    if (!picked) showDevToast("🔍 No entity at that point");
  }
  canvas.addEventListener("click", _onCanvasClickInspect);
  // Edit-mode mouse handlers — drag, place, deselect. Registered always
  // but each handler short-circuits when _editModeActive is false.
  canvas.addEventListener("mousedown", _editorOnMouseDown);
  canvas.addEventListener("mousemove", _editorOnMouseMove);
  canvas.addEventListener("mouseup", _editorOnMouseUp);
  canvas.addEventListener("mouseleave", _editorOnMouseUp);
  // Mouse-wheel scroll pans the camera vertically in edit mode. Passive
  // false so we can preventDefault and stop the page from scrolling
  // when the user's wheel is over the canvas.
  canvas.addEventListener(
    "wheel",
    (event) => {
      if (!_editModeActive) return;
      event.preventDefault();
      // deltaY is positive when scrolling DOWN. The canvas y-axis points
      // down too (lower y = higher altitude). Scroll-down → cameraY
      // increases → view moves down to lower altitude. Matches intuition.
      cameraY += event.deltaY * 0.8;
      _clampEditorCamera();
      _refreshEditorBadgeAltitude();
    },
    { passive: false },
  );

  function drawInspectorOverlay() {
    if (!_inspectorPicked) return;
    if (performance.now() > _inspectorPicked.expiresAt) {
      _inspectorPicked = null;
      return;
    }
    const ttl = _inspectorPicked.expiresAt - performance.now();
    const alpha = Math.min(1, ttl / 1500);
    const { kind, entity } = _inspectorPicked;
    ctx.save();
    ctx.translate(0, -cameraY);
    ctx.lineWidth = 2;
    ctx.strokeStyle = `rgba(79, 163, 255, ${alpha})`;
    if (kind === "platform" || kind === "zone") {
      const w = entity.width || 100;
      const h = kind === "zone" ? entity.height || 80 : 14;
      const x = entity.x - (kind === "zone" ? 0 : w * 0.5);
      const y = entity.y - (kind === "zone" ? 0 : h * 0.5);
      ctx.strokeRect(x - 3, y - 3, w + 6, h + 6);
    } else if (kind === "stickyWall") {
      const w = entity.width || 16;
      const h = entity.height || 100;
      ctx.strokeRect(entity.x - w * 0.5 - 3, entity.y - h * 0.5 - 3, w + 6, h + 6);
    } else if (kind === "zipline") {
      ctx.beginPath();
      ctx.moveTo(entity.x1, entity.y1);
      ctx.lineTo(entity.x2, entity.y2);
      ctx.stroke();
    } else {
      const r = (entity.radius || entity.width * 0.5 || 16) + 4;
      ctx.beginPath();
      ctx.arc(entity.x, entity.y, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  // ──────────────────────────────────────────────────────────────────────
  // Dev action surface for the dashboard's Dev tab
  // ──────────────────────────────────────────────────────────────────────
  // The dashboard lives in sky-sprint-api.js and can't import anything
  // from game.js. Publish the dev actions on a global so the Dev tab
  // can wire its buttons to the same functions that F-keys and the
  // floating dev toolbar already use.
  //
  // Also dispatch a 'sky-sprint:dev-mode-changed' event whenever the
  // developerMode flag flips so the dashboard can show/hide its Dev
  // tab in real time.
  window.SkySprintDev = {
    reroll: () => devRerollLayout(),
    capture: () => devCaptureSnapshot(),
    reload: () => devReloadSnapshot(),
    validate: () => devValidateLevel(),
    inspect: () => devStartInspect(),
    testPlay: (snapshot, levelName) => devTestPlaySnapshot(snapshot, levelName),
    exitTest: () => devExitTestPlay(),
    isTestPlayActive: () => _testPlayActive,
    editLevel: () => devEnterEditMode(),
    exitEdit: () => devExitEditMode(),
    isEditActive: () => _editModeActive,
    editFromSnapshot: (snapshot) => {
      // Load a saved snapshot into the live world, then enter edit mode
      // so the admin can edit it directly. After edits, '📸 Save snapshot'
      // on the editor badge re-captures and 'Save current' in the Admin
      // tab persists as a new (or duplicated) library entry.
      try {
        loadWorldFromSnapshot(snapshot);
      } catch (err) {
        console.error("[edit-from-snapshot] failed:", err);
        return;
      }
      devEnterEditMode();
    },
    openTuner: () => {
      const panel = document.getElementById("object-tuner");
      if (!panel) return;
      panel.classList.remove("hidden");
      renderObjectTuner();
    },
    closeTuner: () => {
      const panel = document.getElementById("object-tuner");
      if (panel) panel.classList.add("hidden");
    },
    isDevModeOn: () => !!playerProfile.developerMode,
    hasCapturedSnapshot: () => !!window.__skySprintLastSnapshot,
    /**
     * Toggle developer mode programmatically (used by the dashboard
     * header pill so admins don't have to dig through the lobby's
     * Customize panel to enable it). No-op for non-admin players —
     * server enforces ADMIN role on every dev-flagged /run/start so
     * a forced-true here would just get rejected at the boundary.
     */
    setDevMode: (on) => {
      if (!isAdminUser() && on) {
        showDevToast("Developer mode is admin-only");
        return false;
      }
      const next = !!on;
      if (playerProfile.developerMode === next) return next;
      playerProfile.developerMode = next;
      savePlayerProfile();
      if (developerModeEl) developerModeEl.checked = next;
      refreshLobbyUi();
      _dispatchDevModeChanged();
      return next;
    },
  };

  function _dispatchDevModeChanged() {
    window.dispatchEvent(
      new CustomEvent("sky-sprint:dev-mode-changed", {
        detail: { developerMode: !!playerProfile.developerMode },
      }),
    );
  }

  function openMainMenu() {
    gameState = "ready";
    stopCelebration();
    clearSummitBanner();
    hideCountdown();
    showOverlay("Sky Sprint", "Race to the summit. Clock starts when you cross the Start Line.", "Start Run", {
      showLobby: true,
    });
  }

  // ──────────────────────────────────────────────────────────────────────
  // First-play onboarding
  // ──────────────────────────────────────────────────────────────────────
  // Three-screen tour shown the first time a browser loads the game.
  // Dismissal is sticky (localStorage 'skysprint:onboarded'='1') so
  // returning players skip straight to the lobby. The overlay is
  // intentionally NOT part of the existing #overlay element — it's a
  // separate fixed-position layer above everything else, including the
  // dashboard / dev toolbar / identity widget.

  const ONBOARDING_LS_KEY = "skysprint:onboarded";
  const ONBOARDING_STEPS = [
    {
      eyebrow: "Welcome",
      title: "Sky Sprint",
      body:
        "Race up a procedurally-generated tower as fast as you can. One " +
        "climb a day — every player gets the same world.",
    },
    {
      eyebrow: "Controls",
      title: "Move, jump, dash",
      body:
        "<strong>A/D</strong> or <strong>← →</strong> move · " +
        "<strong>W</strong> / <strong>Space</strong> jump · " +
        "<strong>Shift</strong> dash · " +
        "<strong>S/↓</strong> drop through · " +
        "<strong>Esc</strong> menu.",
    },
    {
      eyebrow: "Daily challenge",
      title: "Climb today's tower",
      body:
        "A new seed drops every midnight UTC. Clean summit times land on " +
        "the day's leaderboard — open the menu (top-right) to see your rank.",
    },
  ];

  let _onboardingStep = 0;

  function maybeShowOnboarding() {
    let dismissed = false;
    try {
      dismissed = localStorage.getItem(ONBOARDING_LS_KEY) === "1";
    } catch {
      // Privacy mode / disabled storage — show but never persist; better
      // a re-prompt every visit than missing it entirely.
    }
    if (dismissed) return;
    _onboardingStep = 0;
    _renderOnboarding();
  }

  function _ensureOnboardingEl() {
    let el = document.getElementById("onboarding-overlay");
    if (el) return el;
    el = document.createElement("div");
    el.id = "onboarding-overlay";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-label", "Welcome tour");
    Object.assign(el.style, {
      position: "fixed",
      inset: "0",
      zIndex: "200",
      display: "grid",
      placeItems: "center",
      background:
        "linear-gradient(160deg, rgba(7, 32, 58, 0.7), rgba(10, 38, 63, 0.86))",
      backdropFilter: "blur(6px)",
      padding: "1rem",
      pointerEvents: "auto",
      transition: "opacity 220ms ease",
    });
    document.body.appendChild(el);
    return el;
  }

  function _renderOnboarding() {
    const el = _ensureOnboardingEl();
    const step = ONBOARDING_STEPS[_onboardingStep];
    const isLast = _onboardingStep === ONBOARDING_STEPS.length - 1;
    const isFirst = _onboardingStep === 0;

    const dots = ONBOARDING_STEPS
      .map(
        (_, i) =>
          `<span class="onboarding-dot${i === _onboardingStep ? " is-current" : ""}"></span>`,
      )
      .join("");

    el.innerHTML = `
      <div class="onboarding-card">
        <button type="button" class="onboarding-skip" id="onboarding-skip"
                aria-label="Skip welcome tour">Skip</button>
        <span class="onboarding-eyebrow">${escapeHtml(step.eyebrow)}</span>
        <h1 class="onboarding-title">${escapeHtml(step.title)}</h1>
        <p class="onboarding-body">${step.body}</p>
        <div class="onboarding-progress" aria-hidden="true">${dots}</div>
        <div class="onboarding-actions">
          <button type="button" class="onboarding-back" id="onboarding-back"
                  ${isFirst ? "disabled" : ""}>← Back</button>
          <button type="button" class="onboarding-next" id="onboarding-next">
            ${isLast ? "Got it ▶" : "Next →"}
          </button>
        </div>
      </div>
    `;

    el.querySelector("#onboarding-skip").addEventListener("click", _dismissOnboarding);
    el.querySelector("#onboarding-back").addEventListener("click", () => {
      _onboardingStep = Math.max(0, _onboardingStep - 1);
      _renderOnboarding();
    });
    el.querySelector("#onboarding-next").addEventListener("click", () => {
      if (_onboardingStep < ONBOARDING_STEPS.length - 1) {
        _onboardingStep += 1;
        _renderOnboarding();
      } else {
        _dismissOnboarding();
      }
    });
  }

  function _dismissOnboarding() {
    const el = document.getElementById("onboarding-overlay");
    if (!el) return;
    el.style.opacity = "0";
    setTimeout(() => el.remove(), 220);
    try {
      localStorage.setItem(ONBOARDING_LS_KEY, "1");
    } catch {
      // ignore — see maybeShowOnboarding's catch
    }
  }

  // Re-runnable entry point so the Settings tab (or a future help button)
  // can replay the tour on demand. Resets the dismissal flag so the
  // tour shows even on subsequent visits unless the player completes it
  // again (or skips again).
  window.__skySprintShowOnboarding = function showOnboardingAgain() {
    try { localStorage.removeItem(ONBOARDING_LS_KEY); } catch {}
    _onboardingStep = 0;
    _renderOnboarding();
  };

  function showCountdown(text) {
    countdownEl.textContent = text;
    countdownEl.classList.remove("hidden");
  }

  function hideCountdown() {
    countdownEl.classList.add("hidden");
  }

  function clearInput() {
    input.left = false;
    input.right = false;
    input.down = false;
    input.jumpHeld = false;
    input.jumpPressed = false;
    input.jumpReleased = false;
    input.dashPressed = false;
    input.downPressed = false;
  }

  function clampControlValue(control, value) {
    let v = Number.isFinite(value) ? value : Number(control.min);
    v = clamp(v, Number(control.min), Number(control.max));
    if (Number(control.step) >= 1) {
      v = Math.round(v);
    }
    return v;
  }

  function controlDecimals(control) {
    const stepText = String(control.step);
    if (!stepText.includes(".")) {
      return 0;
    }
    return stepText.split(".")[1].length;
  }

  function controlId(path) {
    return `ctrl_${path.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function formatControlValue(control, value) {
    const decimals = controlDecimals(control);
    return Number(value).toFixed(decimals);
  }

  function legendIconMarkup(entry) {
    const iconKey = LEGEND_ICON_BY_NAME[entry.name] ?? "generic";
    const iconSvg = LEGEND_ICON_SVGS[iconKey] ?? LEGEND_ICON_SVGS.generic;
    return `<span class="legend-icon">${iconSvg}</span>`;
  }

  // ─────────────────────────────────────────────────────────────────
  // Object Editor catalog — pivots the legend + tuning controls into
  // a per-object view. Each entry pulls its description from the
  // existing OBJECT_LEGEND_SECTIONS data and lists the tuning paths
  // that act on this specific object. Paths shared across multiple
  // objects (e.g. zones.zoneChanceMultiplier covers Wind + Low-Grav)
  // are listed once on the canonical card and noted in the detail.
  // Anything not directly tied to a single object (Global, Rules,
  // assists.triggerCooldown) is handled by buildGlobalTuningMarkup
  // so it doesn't disappear when we drop the old monolithic
  // 'Tunable Controls' accordion.
  const OBJECT_EDITOR_PATHS = {
    "Static Platform": ["global.platformWidthScale"],
    "Moving Platform": [
      "platforms.movingChanceMultiplier",
      "platforms.movingAmplitudeScale",
      "platforms.movingSpeedScale",
      // Width is shared across all platforms via the global multiplier.
      // Surfacing it here means the dev can adjust width while looking
      // at a moving platform; changes apply to every platform variant.
      "global.platformWidthScale",
    ],
    "One-way Platform": [
      "platforms.onewayChanceMultiplier",
      "global.platformWidthScale",
    ],
    "Crumbly Platform": [
      "platforms.crumblyChanceMultiplier",
      "platforms.crumbleDelaySeconds",
      "platforms.crumbleRespawnSeconds",
      "global.platformWidthScale",
    ],
    "Blink Platform": [
      "platforms.blinkChanceMultiplier",
      "platforms.blinkCycleSpeedScale",
      "global.platformWidthScale",
    ],
    "Ice Surface": [
      "surfaces.iceChanceMultiplier",
      "surfaces.iceDamping",
      "global.platformWidthScale",
    ],
    "Conveyor Surface": [
      "surfaces.conveyorChanceMultiplier",
      "surfaces.conveyorSpeed",
      "global.platformWidthScale",
    ],
    "Spring Pad": [
      "assists.springChanceMultiplier",
      "assists.springVerticalBoost",
      "assists.springHorizontalDamp",
    ],
    "Bounce Pad": [
      "assists.bounceChanceMultiplier",
      "assists.bounceHorizontalBoost",
      "assists.bounceVerticalBoost",
    ],
    "Launcher Pad": [
      "assists.launcherChanceMultiplier",
      "assists.launcherHorizontalBoost",
      "assists.launcherVerticalBoost",
    ],
    "Wind Zone": [
      "zones.zoneChanceMultiplier",
      "zones.windShare",
      "zones.windForceScale",
      "zones.windZoneSizeScale",
    ],
    "Low-Gravity Zone": [
      "zones.lowGravityMin",
      "zones.lowGravityMax",
      "zones.lowGravZoneSizeScale",
    ],
    "Sticky Wall": [
      "traversal.stickyWallChanceMultiplier",
      "traversal.stickyWallHeightScale",
      "traversal.stickyWallWidthScale",
    ],
    Zipline: [
      "traversal.ziplineChanceMultiplier",
      "traversal.ziplineSpeedScale",
      "traversal.ziplineAttachDistance",
    ],
    Saw: [
      "hazards.sawChanceMultiplier",
      "hazards.sawRadiusScale",
      "hazards.sawSpeedScale",
      "hazards.sawAmplitudeScale",
    ],
    Laser: [
      "hazards.laserChanceMultiplier",
      "hazards.laserThicknessScale",
      "hazards.laserCycleSpeedScale",
      "hazards.laserLengthScale",
      "hazards.laserWarnDurationScale",
      "hazards.laserActiveDurationScale",
    ],
    "Oscillating Spike": [
      "hazards.oscSpikeChanceMultiplier",
      "hazards.oscSpikeSizeScale",
      "hazards.oscSpikeSpeedScale",
      "hazards.oscSpikeAmplitudeScale",
    ],
    Firebar: [
      "hazards.firebarChanceMultiplier",
      "hazards.firebarLengthScale",
      "hazards.firebarSpeedScale",
      "hazards.firebarThicknessScale",
    ],
    Patroller: [
      "enemies.patrollerChanceMultiplier",
      "enemies.patrollerSpeedScale",
      "enemies.patrollerSizeScale",
    ],
    Jumper: [
      "enemies.jumperChanceMultiplier",
      "enemies.jumperSpeedScale",
      "enemies.jumperHeightScale",
      "enemies.jumperSizeScale",
    ],
    Shooter: [
      "enemies.shooterChanceMultiplier",
      "enemies.shooterCadenceScale",
      "enemies.shooterChargeTimeScale",
      "enemies.shooterProjectileSpeedScale",
      "enemies.projectileRadiusScale",
      "enemies.shooterSizeScale",
    ],
    Chaser: [
      "enemies.chaserChanceMultiplier",
      "enemies.chaserSpeedScale",
      "enemies.chaserSizeScale",
    ],
    "Enemy Projectile": [
      "enemies.projectileRadiusScale",
      "enemies.shooterProjectileSpeedScale",
    ],
  };

  // ─────────────────────────────────────────────────────────────────
  // Object Studio renderers (option β — multiplier model preserved)
  //
  // Each entry below is a self-contained per-object preview module.
  // The same module powers two surfaces:
  //   - Thumbnail card preview (small, non-interactive) — lives in
  //     the Object Editor list, rendered into a tiny canvas on each
  //     card so the dev sees what current settings look like at a
  //     glance.
  //   - Studio focus modal (large, interactive) — opened via the
  //     '🎬 Studio' button on a card. Renders into a big arena
  //     canvas with drag handles for direct manipulation.
  //
  // Renderers read tuning values live via getTuning(path), so any
  // slider change anywhere flows through the multiplier system into
  // the next animation frame. Drag handles in the Studio call
  // applyTuningOverride(path, value) to write back, exactly like a
  // slider would.
  //
  // Phase 1 ships Moving Platform as the canonical example. Other
  // objects will use the same shape — see OBJECT_EDITOR_PATHS for
  // the full set; renderers will be filled in incrementally.
  // ─────────────────────────────────────────────────────────────────

  // Shared rendering primitives reused by every renderer in
  // STUDIO_RENDERERS so each entry can stay focused on its own object
  // shape rather than re-implementing sky/ground/sizing math.
  function _studioBackdrop(ctx, w, h) {
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, "#0e1a2c");
    grad.addColorStop(1, "#16263d");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "rgba(0, 0, 0, 0.42)";
    ctx.fillRect(0, h * 0.82, w, h * 0.18);
  }

  function _studioSizeFactor(h) {
    return h / 220;
  }

  // Standard 'reference platform' under non-platform objects so the
  // dev sees the object in its native context (saws hover above
  // platforms, springs sit on platforms, enemies stand on them, etc).
  function _studioReferencePlatform(ctx, x, topY, w, h) {
    ctx.fillStyle = "#79cc87";
    ctx.fillRect(x - w / 2, topY, w, h);
    ctx.fillStyle = "#5aa26a";
    ctx.fillRect(x - w / 2, topY + h - h * 0.22, w, h * 0.22);
  }

  // ─────────────────────────────────────────────────────────────────
  // Studio interaction helpers — small reusable trajectories.
  // Each returns {x, y, airborne} for the player at time t so the
  // renderer can call _drawStudioPlayer at the right place.
  //
  // Phase = (t % period) / period drives every interaction. Renderers
  // can compose their own phase calc or use these helpers for the
  // common "approach + engage + leave" patterns.
  // ─────────────────────────────────────────────────────────────────
  function _interactPlatformWalkAcross({ t, period, leftX, rightX, landY, sf, fallDist = 110 }) {
    const phase = (t % period) / period;
    if (phase < 0.18) {
      const lt = phase / 0.18;
      return {
        x: leftX + lt * (rightX - leftX) * 0.18,
        y: (landY - fallDist) + lt * lt * fallDist,
        airborne: lt < 0.95,
      };
    }
    if (phase < 0.78) {
      const lt = (phase - 0.18) / 0.6;
      return {
        x: leftX + (rightX - leftX) * (0.18 + lt * 0.7),
        y: landY,
        airborne: false,
      };
    }
    const lt = (phase - 0.78) / 0.22;
    return {
      x: leftX + (rightX - leftX) * 0.88 + lt * 25 * sf,
      y: landY + lt * lt * fallDist * 1.2,
      airborne: true,
    };
  }

  // 'land then get launched' trajectory used by springs, bounce pads,
  // launchers. dirX/dirY define the launch unit-vector; magnitude
  // scales the arc height/distance.
  function _interactLandAndLaunch({ t, period, padX, padY, sf, dirX, dirY, magnitude }) {
    const phase = (t % period) / period;
    if (phase < 0.32) {
      // Approach + drop in to the pad
      const lt = phase / 0.32;
      const startX = padX - 90 * sf;
      const startY = padY - 100 * sf;
      return {
        x: startX + lt * (padX - startX),
        y: startY + lt * lt * (padY - startY),
        airborne: lt < 0.92,
      };
    }
    if (phase < 0.42) {
      // Brief impact pause (squash visualisation could go here)
      return { x: padX, y: padY, airborne: false };
    }
    // Launch arc — parabolic from pad in direction (dirX, dirY)
    const lt = (phase - 0.42) / 0.58;
    const flyX = padX + dirX * magnitude * lt;
    const flyY = padY + dirY * magnitude * lt + magnitude * 1.4 * lt * lt;
    return { x: flyX, y: flyY, airborne: true };
  }

  function _studioLabel(ctx, text, x, y, opts = {}) {
    ctx.fillStyle = opts.color || "rgba(255, 222, 145, 0.92)";
    ctx.font = `600 ${opts.size || 12}px system-ui, -apple-system, 'Segoe UI', sans-serif`;
    ctx.textAlign = opts.align || "center";
    ctx.fillText(text, x, y);
  }

  const STUDIO_RENDERERS = {
    "Static Platform": {
      render({ ctx, w, h, t, mode }) {
        _studioBackdrop(ctx, w, h);
        const sf = _studioSizeFactor(h);
        const widthScale = getTuning("global.platformWidthScale", 1);
        const platW = 110 * widthScale * sf;
        const platH = 14 * sf;
        const cx = w * 0.5;
        const cy = h * 0.55;
        ctx.fillStyle = "#79cc87";
        ctx.fillRect(cx - platW / 2, cy - platH / 2, platW, platH);
        ctx.fillStyle = "#5aa26a";
        ctx.fillRect(cx - platW / 2, cy + platH / 2 - 3 * sf, platW, 3 * sf);
        // Player approaches → lands → walks across → falls off the right
        const pos = _interactPlatformWalkAcross({
          t, period: 4.5,
          leftX: cx - platW / 2 - 20 * sf,
          rightX: cx + platW / 2 + 4 * sf,
          landY: cy - platH / 2,
          sf,
        });
        _drawStudioPlayer(ctx, pos.x, pos.y, sf);
        if (mode === "studio") {
          _studioLabel(ctx, `${(110 * widthScale).toFixed(0)} px wide  (${widthScale.toFixed(2)}× base)`, cx, h - 14);
        }
      },
    },

    "Moving Platform": {
      // Reference baselines used to translate scale -> visual size.
      // The in-game spawn code procedurally varies actual amplitude /
      // width / period by altitude+biome, so the preview shows a
      // representative mid-altitude instance with these baselines.
      BASE_WIDTH: 110,
      BASE_AMPLITUDE: 70,
      BASE_PERIOD: 2.4,

      // Single render function used for both surfaces. `mode` is
      // 'thumbnail' | 'studio' so the renderer can elide handles /
      // labels when it doesn't have the room.
      render({ ctx, w, h, t, mode }) {
        // Backdrop — sky gradient + ground strip, deliberately
        // muted so the platform pops.
        const grad = ctx.createLinearGradient(0, 0, 0, h);
        grad.addColorStop(0, "#0e1a2c");
        grad.addColorStop(1, "#16263d");
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = "rgba(0, 0, 0, 0.42)";
        ctx.fillRect(0, h * 0.82, w, h * 0.18);

        const cx = w / 2;
        const cy = h * 0.55;
        const widthScale = getTuning("global.platformWidthScale", 1);
        const ampScale = getTuning("platforms.movingAmplitudeScale", 1);
        const speedScale = getTuning("platforms.movingSpeedScale", 1);

        // Studio renders larger so we scale the baselines proportionally
        // by canvas size (anchored to a 220-px reference height).
        const sizeFactor = h / 220;
        const platWidth = this.BASE_WIDTH * widthScale * sizeFactor;
        const amp = this.BASE_AMPLITUDE * ampScale * sizeFactor;
        const period = this.BASE_PERIOD / Math.max(0.05, speedScale);

        // Live oscillation phase
        const phase = (t / period) * Math.PI * 2;
        const offset = Math.sin(phase) * amp;

        // Path ghost — dashed line + endpoints showing oscillation extent
        ctx.strokeStyle = "rgba(120, 200, 220, 0.5)";
        ctx.lineWidth = mode === "studio" ? 2 : 1.5;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(cx - amp, cy);
        ctx.lineTo(cx + amp, cy);
        ctx.stroke();
        ctx.setLineDash([]);

        // Endpoint markers — bigger + grabbable in studio mode
        const handleR = mode === "studio" ? 9 : 4;
        ctx.fillStyle = mode === "studio"
          ? "rgba(255, 222, 145, 0.92)"
          : "rgba(120, 200, 220, 0.7)";
        ctx.beginPath(); ctx.arc(cx - amp, cy, handleR, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(cx + amp, cy, handleR, 0, Math.PI * 2); ctx.fill();
        if (mode === "studio") {
          ctx.strokeStyle = "rgba(0, 0, 0, 0.55)";
          ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.arc(cx - amp, cy, handleR, 0, Math.PI * 2); ctx.stroke();
          ctx.beginPath(); ctx.arc(cx + amp, cy, handleR, 0, Math.PI * 2); ctx.stroke();
        }

        // Platform itself
        const platX = cx + offset;
        const platTop = cy - 7 * sizeFactor;
        const platH = 14 * sizeFactor;
        ctx.fillStyle = "#70c8da";
        ctx.fillRect(platX - platWidth / 2, platTop, platWidth, platH);
        ctx.fillStyle = "#4e96b3";
        ctx.fillRect(platX - platWidth / 2, platTop + platH * 0.66, platWidth, platH * 0.22);

        // Direction arrows on the platform (subtle motion tell)
        ctx.fillStyle = "rgba(255,255,255,0.35)";
        const dir = Math.cos(phase) >= 0 ? 1 : -1;
        const arrowY = platTop + platH * 0.5;
        for (let i = -1; i <= 1; i += 1) {
          const ax = platX + dir * (i * 8 * sizeFactor);
          ctx.beginPath();
          ctx.moveTo(ax - dir * 3 * sizeFactor, arrowY - 3 * sizeFactor);
          ctx.lineTo(ax + dir * 3 * sizeFactor, arrowY);
          ctx.lineTo(ax - dir * 3 * sizeFactor, arrowY + 3 * sizeFactor);
          ctx.closePath(); ctx.fill();
        }

        // Player rides the platform — drops in early in the cycle,
        // lands on it, then oscillates with it for the rest of the
        // loop. Period synced to platform period so the player and
        // platform stay aligned.
        const interactPhase = (t % period) / period;
        let playerX, playerY;
        if (interactPhase < 0.18) {
          // Drop in from above-left
          const lt = interactPhase / 0.18;
          const startX = cx - amp - 40 * sizeFactor;
          const startY = cy - 110 * sizeFactor;
          playerX = startX + lt * (platX - startX);
          playerY = startY + lt * lt * (platTop - startY);
        } else {
          // Riding — track the platform's centre
          playerX = platX;
          playerY = platTop;
        }
        _drawStudioPlayer(ctx, playerX, playerY, sizeFactor);

        // Studio-only: amplitude readout label above the right handle
        if (mode === "studio") {
          ctx.fillStyle = "rgba(255, 222, 145, 0.95)";
          ctx.font = "600 12px system-ui, -apple-system, 'Segoe UI', sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(
            `±${(amp / sizeFactor).toFixed(0)}px  (${ampScale.toFixed(2)}×)`,
            cx, cy - handleR - 8,
          );
          ctx.fillText(
            `${period.toFixed(2)}s / cycle  (${speedScale.toFixed(2)}× speed)`,
            cx, h - 12,
          );
        }
      },

      // Studio interaction — hit-test for the two amplitude handles.
      studioHitTest({ mouseX, mouseY, w, h }) {
        const cx = w / 2;
        const cy = h * 0.55;
        const sizeFactor = h / 220;
        const ampScale = getTuning("platforms.movingAmplitudeScale", 1);
        const amp = this.BASE_AMPLITUDE * ampScale * sizeFactor;
        const handles = [
          { kind: "amp-left", x: cx - amp, y: cy },
          { kind: "amp-right", x: cx + amp, y: cy },
        ];
        for (const handle of handles) {
          const dx = mouseX - handle.x;
          const dy = mouseY - handle.y;
          if (dx * dx + dy * dy < 14 * 14) return handle;
        }
        return null;
      },

      studioDrag({ mouseX, w, h }) {
        const cx = w / 2;
        const sizeFactor = h / 220;
        const distFromCenter = Math.abs(mouseX - cx);
        const newScale = distFromCenter / (this.BASE_AMPLITUDE * sizeFactor);
        const control = TUNING_CONTROL_LOOKUP.get("platforms.movingAmplitudeScale");
        const clamped = clampControlValue(control, newScale);
        setTuning("platforms.movingAmplitudeScale", clamped);
        syncControlInputs("platforms.movingAmplitudeScale", clamped, "studio-drag");
      },
    },

    "One-way Platform": {
      render({ ctx, w, h, t, mode }) {
        _studioBackdrop(ctx, w, h);
        const sf = _studioSizeFactor(h);
        const widthScale = getTuning("global.platformWidthScale", 1);
        const platW = 110 * widthScale * sf;
        const platH = 14 * sf;
        const cx = w * 0.5, cy = h * 0.5;
        ctx.fillStyle = "#a7d991";
        ctx.fillRect(cx - platW / 2, cy - platH / 2, platW, platH);
        ctx.strokeStyle = "#f3ffe7";
        ctx.lineWidth = 1.6 * sf;
        for (let i = -2; i <= 2; i += 1) {
          const ax = cx + i * 18 * sf;
          ctx.beginPath();
          ctx.moveTo(ax - 4 * sf, cy + 2 * sf);
          ctx.lineTo(ax, cy - 3 * sf);
          ctx.lineTo(ax + 4 * sf, cy + 2 * sf);
          ctx.stroke();
        }
        // Player jumps up through the platform from below — arc that
        // peaks above it, falls back, lands on top, then drops through
        // (down-press) to demonstrate both interactions.
        const period = 4.0;
        const phase = (t % period) / period;
        const platTop = cy - platH / 2;
        const apexY = platTop - 70 * sf;
        const startY = cy + 100 * sf;
        let px, py;
        if (phase < 0.35) {
          // Rising arc — passes through platform plane
          const lt = phase / 0.35;
          px = cx - 36 * sf + lt * 24 * sf;
          py = startY + (apexY - startY) * (lt * (2 - lt)); // ease out
        } else if (phase < 0.55) {
          // Standing on top after the arc
          const lt = (phase - 0.35) / 0.2;
          px = cx - 12 * sf + lt * 20 * sf;
          py = platTop;
        } else if (phase < 0.7) {
          // Press Down → drop-through, briefly under the platform
          const lt = (phase - 0.55) / 0.15;
          px = cx + 8 * sf;
          py = platTop + lt * lt * 80 * sf;
        } else {
          // Continue falling off-screen
          const lt = (phase - 0.7) / 0.3;
          px = cx + 8 * sf - lt * 20 * sf;
          py = platTop + 80 * sf + lt * 110 * sf;
        }
        _drawStudioPlayer(ctx, px, py, sf);
        if (mode === "studio") {
          _studioLabel(ctx, "Land from above · drop through with Down", cx, h - 14);
        }
      },
    },

    "Crumbly Platform": {
      render({ ctx, w, h, t, mode }) {
        _studioBackdrop(ctx, w, h);
        const sf = _studioSizeFactor(h);
        const widthScale = getTuning("global.platformWidthScale", 1);
        const delaySec = getTuning("platforms.crumbleDelaySeconds", 0.55);
        const respawnSec = getTuning("platforms.crumbleRespawnSeconds", 2.5);
        const totalCycle = delaySec + respawnSec;
        const cycleT = t % totalCycle;
        const isCrumbling = cycleT < delaySec;
        const crumbleProgress = isCrumbling ? cycleT / delaySec : 0;
        const respawnProgress = !isCrumbling ? (cycleT - delaySec) / respawnSec : 1;
        const platW = 110 * widthScale * sf;
        const platH = 14 * sf;
        const cx = w * 0.5, cy = h * 0.5;
        const platTop = cy - platH / 2;

        // Platform render — shakes during crumble, fades out, fades back in
        ctx.globalAlpha = isCrumbling ? 1 - crumbleProgress * 0.5 : Math.min(1, respawnProgress);
        const shake = isCrumbling ? Math.sin(t * 50) * crumbleProgress * 2 * sf : 0;
        ctx.fillStyle = "#f4d482";
        ctx.fillRect(cx - platW / 2 + shake, cy - platH / 2, platW, platH);
        ctx.strokeStyle = "#8f6a2b";
        ctx.lineWidth = 1.6 * sf;
        for (let i = -1; i <= 1; i += 1) {
          ctx.beginPath();
          ctx.moveTo(cx + i * 22 * sf - 5 * sf, cy - platH / 2 + shake);
          ctx.lineTo(cx + i * 22 * sf + 4 * sf, cy + platH / 2 + shake);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;

        // Player: lands at start of crumble cycle, stands on the
        // platform shaking until it gives way, then falls with it.
        let px, py, airborne;
        if (isCrumbling) {
          if (cycleT < 0.2) {
            // Drop in to land
            const lt = cycleT / 0.2;
            px = cx - 30 * sf + lt * 30 * sf;
            py = platTop - 80 * sf + lt * lt * 80 * sf;
            airborne = lt < 0.95;
          } else {
            // Standing on the shaking platform
            px = cx + shake;
            py = platTop + shake;
            airborne = false;
          }
        } else {
          // After crumble, player falls off-screen
          const lt = Math.min(1, respawnProgress * 1.6);
          px = cx;
          py = platTop + lt * lt * 220 * sf;
          airborne = true;
        }
        _drawStudioPlayer(ctx, px, py, sf);
        if (mode === "studio") {
          _studioLabel(
            ctx,
            isCrumbling ? `Crumbling… (${delaySec.toFixed(2)}s delay)` : `Respawning… (${respawnSec.toFixed(2)}s)`,
            cx, h - 14,
          );
        }
      },
    },

    "Blink Platform": {
      render({ ctx, w, h, t, mode }) {
        _studioBackdrop(ctx, w, h);
        const sf = _studioSizeFactor(h);
        const widthScale = getTuning("global.platformWidthScale", 1);
        const speedScale = getTuning("platforms.blinkCycleSpeedScale", 1);
        const period = 1.6 / Math.max(0.05, speedScale);
        const phase = (t % period) / period;
        const alpha = phase < 0.5 ? 1 : 0.18 + 0.5 * (1 - (phase - 0.5) * 2);
        const platW = 110 * widthScale * sf;
        const platH = 14 * sf;
        const cx = w * 0.5, cy = h * 0.55;
        const platTop = cy - platH / 2;
        ctx.globalAlpha = alpha;
        ctx.fillStyle = "#d9f2ff";
        ctx.fillRect(cx - platW / 2, cy - platH / 2, platW, platH);
        ctx.strokeStyle = "#92bfd4";
        ctx.lineWidth = 1.6 * sf;
        ctx.strokeRect(cx - platW / 2, cy - platH / 2, platW, platH);
        ctx.globalAlpha = 1;
        ctx.fillStyle = "rgba(255, 248, 200, 0.9)";
        ctx.beginPath();
        ctx.arc(cx - platW / 2 + 5 * sf, cy - platH / 2 - 3 * sf, 2.2 * sf, 0, Math.PI * 2);
        ctx.fill();
        // Player times their jump to land while the platform is solid.
        // Run a 2-cycle interaction: first cycle player approaches and
        // stands; second cycle they leap off as the platform fades.
        const interactPhase = (t % (period * 2)) / (period * 2);
        let px, py;
        if (interactPhase < 0.18) {
          // Drop-in onto solid platform (timed to phase < 0.5)
          const lt = interactPhase / 0.18;
          px = cx - 35 * sf + lt * 30 * sf;
          py = platTop - 80 * sf + lt * lt * 80 * sf;
        } else if (interactPhase < 0.5) {
          // Standing — visible only when alpha is high
          px = cx;
          py = platTop;
        } else if (interactPhase < 0.68) {
          // Jump off as platform fades
          const lt = (interactPhase - 0.5) / 0.18;
          px = cx + lt * 30 * sf;
          py = platTop - lt * 50 * sf;
        } else {
          // Off-screen
          const lt = (interactPhase - 0.68) / 0.32;
          px = cx + 30 * sf + lt * 60 * sf;
          py = platTop - 50 * sf + lt * lt * 200 * sf;
        }
        _drawStudioPlayer(ctx, px, py, sf);
        if (mode === "studio") {
          _studioLabel(ctx, `${period.toFixed(2)}s on/off cycle — time your jump`, cx, h - 14);
        }
      },
    },

    "Ice Surface": {
      render({ ctx, w, h, t, mode }) {
        _studioBackdrop(ctx, w, h);
        const sf = _studioSizeFactor(h);
        const widthScale = getTuning("global.platformWidthScale", 1);
        const platW = 110 * widthScale * sf;
        const platH = 14 * sf;
        const cx = w * 0.5, cy = h * 0.55;
        const platTop = cy - platH / 2;
        ctx.fillStyle = "#79cc87";
        ctx.fillRect(cx - platW / 2, cy - platH / 2, platW, platH);
        ctx.fillStyle = "#c5f4ff";
        ctx.fillRect(cx - platW / 2, cy - platH / 2, platW, 5 * sf);
        // Player drops on, slides across with momentum, slides off the
        // right edge — momentum carries them past it.
        const period = 4.5;
        const phase = (t % period) / period;
        let px, py;
        if (phase < 0.2) {
          const lt = phase / 0.2;
          px = cx - platW / 2 - 20 * sf + lt * 30 * sf;
          py = platTop - 80 * sf + lt * lt * 80 * sf;
        } else if (phase < 0.75) {
          // Sliding rightward with eased acceleration (low friction)
          const lt = (phase - 0.2) / 0.55;
          const eased = lt * lt * (3 - 2 * lt);
          px = cx - platW / 2 + 10 * sf + eased * (platW - 4 * sf);
          py = platTop;
        } else {
          // Past the edge — momentum keeps the player moving forward
          // while gravity pulls them down
          const lt = (phase - 0.75) / 0.25;
          px = cx + platW / 2 + 6 * sf + lt * 60 * sf;
          py = platTop + lt * lt * 180 * sf;
        }
        _drawStudioPlayer(ctx, px, py, sf);
        if (mode === "studio") {
          const damping = getTuning("surfaces.iceDamping", 6);
          _studioLabel(ctx, `Damping ${damping.toFixed(2)} (lower = more slippery — player overshoots edges)`, cx, h - 14);
        }
      },
    },

    "Conveyor Surface": {
      render({ ctx, w, h, t, mode }) {
        _studioBackdrop(ctx, w, h);
        const sf = _studioSizeFactor(h);
        const widthScale = getTuning("global.platformWidthScale", 1);
        const speed = getTuning("surfaces.conveyorSpeed", 240);
        const platW = 110 * widthScale * sf;
        const platH = 14 * sf;
        const cx = w * 0.5, cy = h * 0.55;
        const platTop = cy - platH / 2;
        ctx.fillStyle = "#79cc87";
        ctx.fillRect(cx - platW / 2, cy - platH / 2, platW, platH);
        const scrollOffset = (t * speed * 0.04) % (12 * sf);
        ctx.strokeStyle = "#ecf8ff";
        ctx.lineWidth = 1.6 * sf;
        for (let x = cx - platW / 2 + scrollOffset; x < cx + platW / 2; x += 12 * sf) {
          ctx.beginPath();
          ctx.moveTo(x - 3 * sf, cy + 2 * sf);
          ctx.lineTo(x + 1 * sf, cy);
          ctx.lineTo(x - 3 * sf, cy - 2 * sf);
          ctx.stroke();
        }
        // Player drops in, gets pushed across by the belt at the
        // belt's speed (visualised — they don't have to walk).
        const period = 4.0;
        const phase = (t % period) / period;
        let px, py;
        if (phase < 0.2) {
          const lt = phase / 0.2;
          px = cx - platW / 2 - 10 * sf + lt * 26 * sf;
          py = platTop - 80 * sf + lt * lt * 80 * sf;
        } else if (phase < 0.78) {
          const lt = (phase - 0.2) / 0.58;
          const beltDrift = (speed / 240) * 0.9;
          px = cx - platW / 2 + 16 * sf + lt * platW * beltDrift;
          py = platTop;
        } else {
          const lt = (phase - 0.78) / 0.22;
          px = cx + platW / 2 + lt * 40 * sf;
          py = platTop + lt * lt * 180 * sf;
        }
        _drawStudioPlayer(ctx, px, py, sf);
        if (mode === "studio") {
          _studioLabel(ctx, `${speed.toFixed(0)} px/s push → (carries the player)`, cx, h - 14);
        }
      },
    },

    "Spring Pad": {
      render({ ctx, w, h, t, mode }) {
        _studioBackdrop(ctx, w, h);
        const sf = _studioSizeFactor(h);
        const widthScale = getTuning("global.platformWidthScale", 1);
        const sizeScale = getTuning("global.objectSizeScale", 1);
        const boost = getTuning("assists.springVerticalBoost", 1040);
        const platW = 110 * widthScale * sf;
        const platH = 14 * sf;
        const cx = w * 0.42, cy = h * 0.7;
        const platTop = cy - platH / 2;
        _studioReferencePlatform(ctx, cx, cy - platH / 2, platW, platH);

        // Cycle: player approaches, lands on spring, spring squashes,
        // player rockets up. Looped at 2.0 s.
        const period = 2.0;
        const phase = (t % period) / period;

        // Spring squash visual — synced to landing impact
        let squash = 1;
        if (phase >= 0.32 && phase < 0.42) {
          // Squash window during impact
          const lt = (phase - 0.32) / 0.1;
          squash = 1 - 0.55 * Math.sin(lt * Math.PI);
        }
        const springW = 30 * sizeScale * sf;
        const springH = 14 * sizeScale * sf * squash;
        const spX = cx, spY = cy - platH / 2;
        ctx.fillStyle = "#ffec92";
        ctx.fillRect(spX - springW / 2, spY - springH, springW, springH);
        ctx.strokeStyle = "#82602c";
        ctx.lineWidth = 1.6 * sf;
        for (let i = 0; i < 3; i += 1) {
          const yy = spY - springH + (i + 1) * springH / 4;
          ctx.beginPath();
          ctx.moveTo(spX - springW / 2 + 2, yy);
          ctx.lineTo(spX + springW / 2 - 2, yy);
          ctx.stroke();
        }

        // Player trajectory: drop in → land → boost up → fall back
        const padTopY = spY - springH;
        const launchHeight = (boost / 1040) * 180 * sf; // visual scale
        let px, py;
        if (phase < 0.32) {
          const lt = phase / 0.32;
          px = cx - 70 * sf + lt * 70 * sf;
          py = padTopY - 80 * sf + lt * lt * 80 * sf;
        } else if (phase < 0.42) {
          // Brief impact pause
          px = cx;
          py = padTopY;
        } else {
          // Launch arc — peaks at the apex height
          const lt = (phase - 0.42) / 0.58;
          px = cx;
          py = padTopY - launchHeight * Math.sin(lt * Math.PI);
        }
        _drawStudioPlayer(ctx, px, py, sf);
        if (mode === "studio") {
          _studioLabel(ctx, `Vertical boost: ${boost.toFixed(0)} px/s ↑`, cx, h - 14);
        }
      },
    },

    "Bounce Pad": {
      render({ ctx, w, h, t, mode }) {
        _studioBackdrop(ctx, w, h);
        const sf = _studioSizeFactor(h);
        const widthScale = getTuning("global.platformWidthScale", 1);
        const sizeScale = getTuning("global.objectSizeScale", 1);
        const hboost = getTuning("assists.bounceHorizontalBoost", 520);
        const vboost = getTuning("assists.bounceVerticalBoost", 760);
        const platW = 110 * widthScale * sf;
        const platH = 14 * sf;
        const cx = w * 0.42, cy = h * 0.55;
        _studioReferencePlatform(ctx, cx, cy - platH / 2, platW, platH);
        const padW = 32 * sizeScale * sf;
        const padH = 10 * sizeScale * sf;
        const padY = cy - platH / 2 - padH;
        ctx.fillStyle = "#9bf6bc";
        ctx.fillRect(cx - padW / 2, padY, padW, padH);
        // Boost-vector arrow — length scales with the actual boost
        // magnitudes (px/s) so the dev sees how the launch changes
        // when sliders move. The vector originates at the pad centre.
        const boostScaleFactor = 0.06 * sf; // px/s -> screen px
        const vecLen = Math.sqrt(hboost * hboost + vboost * vboost) * boostScaleFactor;
        const dirX = hboost / Math.max(1, Math.sqrt(hboost * hboost + vboost * vboost));
        const dirY = -vboost / Math.max(1, Math.sqrt(hboost * hboost + vboost * vboost));
        const tipX = cx + dirX * vecLen;
        const tipY = padY + padH / 2 + dirY * vecLen;
        ctx.strokeStyle = "rgba(159, 245, 188, 0.95)";
        ctx.lineWidth = 3 * sf;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(cx, padY + padH / 2);
        ctx.lineTo(tipX, tipY);
        ctx.stroke();
        // Arrowhead
        ctx.fillStyle = "rgba(159, 245, 188, 0.95)";
        const headSize = 6 * sf;
        const angle = Math.atan2(tipY - (padY + padH / 2), tipX - cx);
        ctx.beginPath();
        ctx.moveTo(tipX, tipY);
        ctx.lineTo(tipX - Math.cos(angle - 0.4) * headSize, tipY - Math.sin(angle - 0.4) * headSize);
        ctx.lineTo(tipX - Math.cos(angle + 0.4) * headSize, tipY - Math.sin(angle + 0.4) * headSize);
        ctx.closePath();
        ctx.fill();
        ctx.lineCap = "butt";
        // Player approaches, lands on the bounce pad, gets launched
        // diagonally along the boost vector.
        const period = 2.4;
        const phase = (t % period) / period;
        const padTopY = padY;
        const mag = Math.sqrt(hboost * hboost + vboost * vboost);
        const launchScale = 0.16 * sf;
        let pxa, pya;
        if (phase < 0.34) {
          const lt = phase / 0.34;
          pxa = cx - 80 * sf + lt * 80 * sf;
          pya = padTopY - 90 * sf + lt * lt * 90 * sf;
        } else if (phase < 0.42) {
          pxa = cx;
          pya = padTopY;
        } else {
          // Diagonal arc following the boost vector
          const lt = (phase - 0.42) / 0.58;
          const dx = hboost / Math.max(1, mag);
          const dy = -vboost / Math.max(1, mag);
          const arc = Math.sin(lt * Math.PI);
          pxa = cx + dx * mag * launchScale * lt;
          pya = padTopY + dy * mag * launchScale * arc + lt * lt * 60 * sf; // gravity
        }
        _drawStudioPlayer(ctx, pxa, pya, sf);
        if (mode === "studio") {
          _studioLabel(ctx, `Launch: ${hboost.toFixed(0)} → · ${vboost.toFixed(0)} ↑ (px/s)`, cx, h - 14);
        }
      },
    },

    "Launcher Pad": {
      render({ ctx, w, h, t, mode }) {
        _studioBackdrop(ctx, w, h);
        const sf = _studioSizeFactor(h);
        const widthScale = getTuning("global.platformWidthScale", 1);
        const sizeScale = getTuning("global.objectSizeScale", 1);
        const hboost = getTuning("assists.launcherHorizontalBoost", 260);
        const vboost = getTuning("assists.launcherVerticalBoost", 1240);
        const platW = 110 * widthScale * sf;
        const platH = 14 * sf;
        const cx = w * 0.42, cy = h * 0.55;
        _studioReferencePlatform(ctx, cx, cy - platH / 2, platW, platH);
        const padW = 32 * sizeScale * sf;
        const padH = 12 * sizeScale * sf;
        const padY = cy - platH / 2 - padH;
        ctx.fillStyle = "#ffc68e";
        ctx.fillRect(cx - padW / 2, padY, padW, padH);
        // Boost-vector arrow — same shape as Bounce Pad but pointing
        // mostly up. Length scales with the boost magnitudes.
        const boostScaleFactor = 0.04 * sf;
        const mag = Math.sqrt(hboost * hboost + vboost * vboost);
        const vecLen = mag * boostScaleFactor;
        const dirX = hboost / Math.max(1, mag);
        const dirY = -vboost / Math.max(1, mag);
        const tipX = cx + dirX * vecLen;
        const tipY = padY + padH / 2 + dirY * vecLen;
        ctx.strokeStyle = "rgba(255, 198, 142, 0.95)";
        ctx.lineWidth = 3 * sf;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(cx, padY + padH / 2);
        ctx.lineTo(tipX, tipY);
        ctx.stroke();
        ctx.fillStyle = "rgba(255, 198, 142, 0.95)";
        const headSize = 7 * sf;
        const angle = Math.atan2(tipY - (padY + padH / 2), tipX - cx);
        ctx.beginPath();
        ctx.moveTo(tipX, tipY);
        ctx.lineTo(tipX - Math.cos(angle - 0.4) * headSize, tipY - Math.sin(angle - 0.4) * headSize);
        ctx.lineTo(tipX - Math.cos(angle + 0.4) * headSize, tipY - Math.sin(angle + 0.4) * headSize);
        ctx.closePath();
        ctx.fill();
        ctx.lineCap = "butt";
        // Burst flame syncs to player landing — fires on impact
        const period = 2.6;
        const phase = (t % period) / period;
        if (phase >= 0.36 && phase < 0.46) {
          const lt = (phase - 0.36) / 0.1;
          ctx.globalAlpha = 1 - lt;
          ctx.fillStyle = "#ffc06a";
          for (let i = -3; i <= 3; i += 1) {
            ctx.beginPath();
            ctx.arc(cx + i * 3 * sf, padY - 6 * sf - i * i * sf * 0.4, 1.8 * sf, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.globalAlpha = 1;
        }
        // Player approaches, lands on launcher, gets sent straight up
        // (with the launcher's horizontal kick if any).
        const padTopY = padY;
        const launchHeightPx = (vboost / 1240) * 220 * sf;
        const launchSideways = (hboost / 260) * 80 * sf;
        let pxL, pyL;
        if (phase < 0.36) {
          const lt = phase / 0.36;
          pxL = cx - 80 * sf + lt * 80 * sf;
          pyL = padTopY - 80 * sf + lt * lt * 80 * sf;
        } else if (phase < 0.46) {
          pxL = cx;
          pyL = padTopY;
        } else {
          const lt = (phase - 0.46) / 0.54;
          pxL = cx + lt * launchSideways;
          pyL = padTopY - launchHeightPx * Math.sin(lt * Math.PI);
        }
        _drawStudioPlayer(ctx, pxL, pyL, sf);
        if (mode === "studio") {
          _studioLabel(ctx, `Launch: ${hboost.toFixed(0)} → · ${vboost.toFixed(0)} ↑ (px/s)`, cx, h - 14);
        }
      },
    },

    "Wind Zone": {
      render({ ctx, w, h, t, mode }) {
        _studioBackdrop(ctx, w, h);
        const sf = _studioSizeFactor(h);
        const sizeScale = getTuning("global.objectSizeScale", 1);
        const force = getTuning("zones.windForceScale", 1);
        const zoneSize = getTuning("zones.windZoneSizeScale", 1);
        const zw = 200 * sizeScale * zoneSize * sf;
        const zh = 110 * sizeScale * zoneSize * sf;
        const cx = w * 0.42, cy = h * 0.5;
        ctx.fillStyle = "rgba(127, 214, 255, 0.16)";
        ctx.fillRect(cx - zw / 2, cy - zh / 2, zw, zh);
        ctx.strokeStyle = "rgba(175, 233, 255, 0.65)";
        ctx.lineWidth = 1.4 * sf;
        ctx.strokeRect(cx - zw / 2, cy - zh / 2, zw, zh);
        // Flow particles drifting right
        const particleCount = 12;
        for (let i = 0; i < particleCount; i += 1) {
          const py = cy - zh / 2 + ((i * 11.7) % zh);
          const phase = (t * 80 + i * 50) % zw;
          const px = cx - zw / 2 + phase;
          ctx.fillStyle = "rgba(189, 240, 255, 0.7)";
          ctx.beginPath();
          ctx.arc(px, py, 1.6 * sf, 0, Math.PI * 2);
          ctx.fill();
        }
        // Direction marker on top edge
        ctx.fillStyle = "rgba(189, 240, 255, 0.85)";
        ctx.font = `600 ${10 * sf}px system-ui`;
        ctx.textAlign = "left";
        ctx.fillText("→ wind →", cx - zw / 2 + 6 * sf, cy - zh / 2 + 12 * sf);
        // Player drifts through the zone, pushed by the wind. Loops
        // entry-from-left → drift → exit-right.
        const period = 4.2;
        const phase = (t % period) / period;
        const playerStartX = cx - zw / 2 - 60 * sf;
        const playerEndX = cx + zw / 2 + 60 * sf;
        const playerY = cy + zh * 0.18 + Math.sin(phase * Math.PI * 2) * 14 * sf;
        // Speed up while inside the zone, normal walk outside
        let lerpT;
        if (phase < 0.25) lerpT = phase / 0.25 * 0.3;
        else if (phase < 0.75) lerpT = 0.3 + (phase - 0.25) / 0.5 * 0.4;
        else lerpT = 0.7 + (phase - 0.75) / 0.25 * 0.3;
        const playerX = playerStartX + (playerEndX - playerStartX) * lerpT;
        _drawStudioPlayer(ctx, playerX, playerY, sf);
        if (mode === "studio") {
          _studioLabel(ctx, `Force ${force.toFixed(2)}× — drifts the player along its axis`, w / 2, h - 14);
        }
      },
    },

    "Low-Gravity Zone": {
      render({ ctx, w, h, t, mode }) {
        _studioBackdrop(ctx, w, h);
        const sf = _studioSizeFactor(h);
        const sizeScale = getTuning("global.objectSizeScale", 1);
        const gravMin = getTuning("zones.lowGravityMin", 0.32);
        const gravMax = getTuning("zones.lowGravityMax", 0.6);
        const zoneSize = getTuning("zones.lowGravZoneSizeScale", 1);
        const zw = 200 * sizeScale * zoneSize * sf;
        const zh = 130 * sizeScale * zoneSize * sf;
        const cx = w * 0.42, cy = h * 0.5;
        ctx.fillStyle = "rgba(174, 236, 224, 0.16)";
        ctx.fillRect(cx - zw / 2, cy - zh / 2, zw, zh);
        ctx.strokeStyle = "rgba(205, 250, 238, 0.7)";
        ctx.lineWidth = 1.4 * sf;
        ctx.strokeRect(cx - zw / 2, cy - zh / 2, zw, zh);
        // Floating particles drift up & sway
        for (let i = 0; i < 9; i += 1) {
          const baseX = cx - zw / 2 + ((i * 23.4) % zw);
          const sway = Math.sin(t * 0.6 + i) * 6 * sf;
          const lift = ((t * 12 + i * 13) % zh);
          const py = cy + zh / 2 - lift;
          ctx.fillStyle = "rgba(218, 255, 247, 0.7)";
          ctx.beginPath();
          ctx.arc(baseX + sway, py, 2.4 * sf, 0, Math.PI * 2);
          ctx.fill();
        }
        // Player approaches and floats inside — vertical drift slowed
        // by reduced gravity, forming an exaggerated jump arc.
        const period = 4.5;
        const phase = (t % period) / period;
        let pxLG, pyLG;
        if (phase < 0.2) {
          // Walking in from the left
          const lt = phase / 0.2;
          pxLG = cx - zw / 2 - 60 * sf + lt * (60 * sf);
          pyLG = cy + zh * 0.4;
        } else if (phase < 0.85) {
          // Float arc inside the zone
          const lt = (phase - 0.2) / 0.65;
          pxLG = cx - zw / 2 + lt * zw;
          pyLG = cy + zh * 0.4 - 90 * sf * Math.sin(lt * Math.PI);
        } else {
          // Walking out the right side
          const lt = (phase - 0.85) / 0.15;
          pxLG = cx + zw / 2 + lt * 60 * sf;
          pyLG = cy + zh * 0.4;
        }
        _drawStudioPlayer(ctx, pxLG, pyLG, sf);
        if (mode === "studio") {
          _studioLabel(ctx, `Gravity ${gravMin.toFixed(2)}–${gravMax.toFixed(2)}× — float longer, jump higher`, w / 2, h - 14);
        }
      },
    },

    "Sticky Wall": {
      BASE_HEIGHT: 130,
      BASE_WIDTH: 18,
      render({ ctx, w, h, t, mode }) {
        _studioBackdrop(ctx, w, h);
        const sf = _studioSizeFactor(h);
        const heightScale = getTuning("traversal.stickyWallHeightScale", 1);
        const widthScale = getTuning("traversal.stickyWallWidthScale", 1);
        const wallW = this.BASE_WIDTH * widthScale * sf;
        const wallH = this.BASE_HEIGHT * heightScale * sf;
        const cx = w * 0.42, cy = h * 0.5;
        const wallTop = cy - wallH / 2;
        const wallBottom = cy + wallH / 2;
        ctx.fillStyle = "rgba(133, 192, 210, 0.78)";
        ctx.fillRect(cx - wallW / 2, wallTop, wallW, wallH);
        ctx.strokeStyle = "rgba(199, 240, 255, 0.85)";
        ctx.lineWidth = 1.5 * sf;
        ctx.strokeRect(cx - wallW / 2, wallTop, wallW, wallH);
        // Grip texture
        ctx.strokeStyle = "rgba(228, 247, 255, 0.7)";
        ctx.lineWidth = 1 * sf;
        for (let y = wallTop + 6 * sf; y < wallBottom - 6 * sf; y += 8 * sf) {
          ctx.beginPath();
          ctx.moveTo(cx - wallW / 2 + 2, y);
          ctx.lineTo(cx + wallW / 2 - 2, y + 2 * sf);
          ctx.stroke();
        }
        // Drag handles — top sets height, side sets width
        if (mode === "studio") {
          const handleR = 9 * sf;
          ctx.fillStyle = "rgba(255, 222, 145, 0.92)";
          ctx.strokeStyle = "rgba(0, 0, 0, 0.55)";
          ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.arc(cx, wallTop, handleR, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
          ctx.beginPath(); ctx.arc(cx + wallW / 2, cy, handleR, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        }
        // Player approaches in mid-air, attaches to the wall, slides
        // down, kicks off in the opposite direction.
        const period = 3.8;
        const phase = (t % period) / period;
        let pxW, pyW;
        if (phase < 0.18) {
          // Approach arc — falling from upper-right toward the wall
          const lt = phase / 0.18;
          pxW = cx + wallW * 2.6 - lt * (wallW * 1.0);
          pyW = wallTop + lt * lt * 30 * sf;
        } else if (phase < 0.7) {
          // Sliding down the wall
          const lt = (phase - 0.18) / 0.52;
          pxW = cx + wallW * 0.85;
          pyW = wallTop + lt * wallH;
        } else {
          // Wall-jump — kick off back to the right
          const lt = (phase - 0.7) / 0.3;
          pxW = cx + wallW * 0.85 + lt * (wallW * 4) * lt;
          pyW = wallBottom - 20 * sf - lt * 40 * sf + lt * lt * 60 * sf;
        }
        _drawStudioPlayer(ctx, pxW, pyW, sf);
        if (mode === "studio") {
          _studioLabel(
            ctx,
            `Height ${(this.BASE_HEIGHT * heightScale).toFixed(0)}px (${heightScale.toFixed(2)}×) · Width ${(this.BASE_WIDTH * widthScale).toFixed(0)}px (${widthScale.toFixed(2)}×)`,
            w / 2, h - 14,
          );
        }
      },
      studioHitTest({ mouseX, mouseY, w, h }) {
        const cx = w * 0.42, cy = h * 0.5;
        const sf = _studioSizeFactor(h);
        const heightScale = getTuning("traversal.stickyWallHeightScale", 1);
        const widthScale = getTuning("traversal.stickyWallWidthScale", 1);
        const wallW = this.BASE_WIDTH * widthScale * sf;
        const wallH = this.BASE_HEIGHT * heightScale * sf;
        const handles = [
          { kind: "wall-height", x: cx, y: cy - wallH / 2 },
          { kind: "wall-width", x: cx + wallW / 2, y: cy },
        ];
        for (const handle of handles) {
          const dx = mouseX - handle.x;
          const dy = mouseY - handle.y;
          if (dx * dx + dy * dy < 14 * 14) return handle;
        }
        return null;
      },
      studioDrag({ handle, mouseX, mouseY, w, h }) {
        const cx = w * 0.42, cy = h * 0.5;
        const sf = _studioSizeFactor(h);
        if (handle.kind === "wall-height") {
          const halfHeight = Math.abs(mouseY - cy);
          const newScale = (halfHeight * 2) / (this.BASE_HEIGHT * sf);
          const ctrl = TUNING_CONTROL_LOOKUP.get("traversal.stickyWallHeightScale");
          const clamped = clampControlValue(ctrl, newScale);
          setTuning("traversal.stickyWallHeightScale", clamped);
          syncControlInputs("traversal.stickyWallHeightScale", clamped, "studio-drag");
        } else if (handle.kind === "wall-width") {
          const halfWidth = Math.abs(mouseX - cx);
          const newScale = (halfWidth * 2) / (this.BASE_WIDTH * sf);
          const ctrl = TUNING_CONTROL_LOOKUP.get("traversal.stickyWallWidthScale");
          const clamped = clampControlValue(ctrl, newScale);
          setTuning("traversal.stickyWallWidthScale", clamped);
          syncControlInputs("traversal.stickyWallWidthScale", clamped, "studio-drag");
        }
      },
    },

    Zipline: {
      render({ ctx, w, h, t, mode }) {
        _studioBackdrop(ctx, w, h);
        const sf = _studioSizeFactor(h);
        const speedScale = getTuning("traversal.ziplineSpeedScale", 1);
        const attachDistance = getTuning("traversal.ziplineAttachDistance", 18);
        const x1 = w * 0.18, y1 = h * 0.32;
        const x2 = w * 0.78, y2 = h * 0.62;
        // Attach-distance glow — visualises how close the player needs
        // to come to latch on. Drawn under the cable so the cable stays
        // crisp on top.
        ctx.strokeStyle = "rgba(255, 222, 145, 0.16)";
        ctx.lineWidth = attachDistance * 2 * sf;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.lineCap = "butt";
        // Cable
        ctx.strokeStyle = "rgba(232, 245, 255, 0.85)";
        ctx.lineWidth = 2.4 * sf;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        // Endpoint posts
        ctx.fillStyle = "rgba(128, 168, 200, 0.75)";
        ctx.fillRect(x1 - 3 * sf, y1, 6 * sf, h * 0.18);
        ctx.fillRect(x2 - 3 * sf, y2, 6 * sf, h * 0.18);
        // Rider sliding down the line
        const period = 2.6 / Math.max(0.05, speedScale);
        const ride = (t % period) / period;
        const px = x1 + (x2 - x1) * ride;
        const py = y1 + (y2 - y1) * ride;
        _drawStudioPlayer(ctx, px, py, sf);
        // Trolley dot
        ctx.fillStyle = "#fff8be";
        ctx.beginPath();
        ctx.arc(px, py - PLAYER_HEIGHT * sf - 3 * sf, 2.6 * sf, 0, Math.PI * 2);
        ctx.fill();
        if (mode === "studio") {
          _studioLabel(
            ctx,
            `Ride: ${period.toFixed(2)}s end-to-end (${speedScale.toFixed(2)}×) · catch radius ${attachDistance.toFixed(0)}px`,
            w / 2, h - 14,
          );
        }
      },
    },

    "Checkpoint Marker": {
      render({ ctx, w, h, t, mode }) {
        _studioBackdrop(ctx, w, h);
        const sf = _studioSizeFactor(h);
        const platW = 110 * sf, platH = 14 * sf;
        const cx = w * 0.5, cy = h * 0.55;
        _studioReferencePlatform(ctx, cx, cy - platH / 2, platW, platH);
        const halo = 0.5 + 0.5 * Math.sin(t * 2);
        ctx.strokeStyle = `rgba(255, 233, 160, ${0.4 + 0.5 * halo})`;
        ctx.lineWidth = 2 * sf;
        ctx.beginPath();
        ctx.arc(cx, cy - 24 * sf, 22 * sf, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = "#ffd670";
        ctx.fillRect(cx - 1 * sf, cy - 50 * sf, 2 * sf, 32 * sf);
        ctx.beginPath();
        ctx.moveTo(cx + 1 * sf, cy - 48 * sf);
        ctx.lineTo(cx + 16 * sf, cy - 42 * sf);
        ctx.lineTo(cx + 1 * sf, cy - 36 * sf);
        ctx.fill();
        // Player walks across the platform passing the flag
        const pos = _interactPlatformWalkAcross({
          t, period: 4.5,
          leftX: cx - platW / 2 - 20 * sf,
          rightX: cx + platW / 2 + 4 * sf,
          landY: cy - platH / 2,
          sf,
        });
        _drawStudioPlayer(ctx, pos.x, pos.y, sf);
        if (mode === "studio") {
          _studioLabel(ctx, "Last safe non-temporary platform — respawn point on death", w / 2, h - 14);
        }
      },
    },

    "Start Line": {
      render({ ctx, w, h, t, mode }) {
        _studioBackdrop(ctx, w, h);
        const sf = _studioSizeFactor(h);
        const lineY = h * 0.55;
        ctx.fillStyle = "#fff4b5";
        ctx.fillRect(w * 0.08, lineY, w * 0.84, 4 * sf);
        ctx.fillStyle = "#ffc756";
        for (let i = 0; i < 6; i += 1) {
          const bx = w * 0.1 + i * (w * 0.13);
          ctx.fillRect(bx, lineY - 5 * sf, 12 * sf, 4 * sf);
        }
        ctx.fillStyle = "rgba(255, 234, 178, 0.9)";
        ctx.font = `700 ${12 * sf}px system-ui`;
        ctx.textAlign = "center";
        ctx.fillText("START LINE", w / 2, lineY + 22 * sf);
        // Player runs from the left, crosses the line (race timer
        // would start in-game), continues right.
        const period = 3.6;
        const phase = (t % period) / period;
        const startX = w * 0.08, endX = w * 0.92;
        const px = startX + (endX - startX) * phase;
        _drawStudioPlayer(ctx, px, lineY, sf);
        if (mode === "studio") {
          _studioLabel(ctx, "Race timer starts when crossed upward", w / 2, h - 14);
        }
      },
    },

    "Finish Line": {
      render({ ctx, w, h, t, mode }) {
        _studioBackdrop(ctx, w, h);
        const sf = _studioSizeFactor(h);
        const lineY = h * 0.55;
        ctx.fillStyle = "#f8fafc";
        ctx.fillRect(w * 0.08, lineY, w * 0.84, 4 * sf);
        // Checkered band
        const tilesAcross = 12;
        const tileW = (w * 0.84) / tilesAcross;
        for (let i = 0; i < tilesAcross; i += 1) {
          ctx.fillStyle = i % 2 === 0 ? "#202a36" : "#ffffff";
          ctx.fillRect(w * 0.08 + i * tileW, lineY - 8 * sf, tileW, 6 * sf);
        }
        ctx.fillStyle = "rgba(255, 234, 178, 0.9)";
        ctx.font = `700 ${12 * sf}px system-ui`;
        ctx.textAlign = "center";
        ctx.fillText("FINISH", w / 2, lineY + 22 * sf);
        // Player runs from the left, crosses the finish line — looped
        // to demonstrate "this is the moment the run ends".
        const period = 3.6;
        const phase = (t % period) / period;
        const startX = w * 0.08, endX = w * 0.92;
        const px = startX + (endX - startX) * phase;
        _drawStudioPlayer(ctx, px, lineY, sf);
        if (mode === "studio") {
          _studioLabel(ctx, "Crossing this completes the run", w / 2, h - 14);
        }
      },
    },

    "Countdown Barrier": {
      render({ ctx, w, h, t, mode }) {
        _studioBackdrop(ctx, w, h);
        const sf = _studioSizeFactor(h);
        const lineY = h * 0.55;
        ctx.fillStyle = "rgba(255, 232, 117, 0.55)";
        ctx.fillRect(w * 0.08, lineY - 4 * sf, w * 0.84, 8 * sf);
        ctx.fillStyle = "#fff3ba";
        ctx.fillRect(w * 0.08, lineY, w * 0.84, 2 * sf);
        const phase = Math.floor(t) % 4;
        const label = phase === 0 ? "3" : phase === 1 ? "2" : phase === 2 ? "1" : "GO";
        ctx.fillStyle = "rgba(255, 244, 200, 0.95)";
        ctx.font = `800 ${28 * sf}px system-ui`;
        ctx.textAlign = "center";
        ctx.fillText(label, w / 2, lineY - 12 * sf);
        // Player approaches the barrier. Held below it during 3-2-1,
        // released on GO. Loops with the countdown's 4-second cycle.
        const cycleT = t % 4;
        let px;
        if (cycleT < 0.6) {
          // Approaching from the left
          const lt = cycleT / 0.6;
          px = w * 0.1 + lt * (w * 0.32);
        } else if (cycleT < 3) {
          // Held at the barrier (small bouncing motion)
          const bobX = Math.sin(cycleT * 8) * 3 * sf;
          px = w * 0.42 + bobX;
        } else {
          // GO — released, runs through
          const lt = (cycleT - 3) / 1;
          px = w * 0.42 + lt * (w * 0.5);
        }
        _drawStudioPlayer(ctx, px, lineY, sf);
        if (mode === "studio") {
          _studioLabel(ctx, "Holds the player below until 3-2-1-GO completes", w / 2, h - 14);
        }
      },
    },

    Saw: {
      // Reference baselines: actual game saws spawn with random
      // moveAmp 30..120 px, radius 10..15 px, moveSpeed 0.9..2.2 Hz.
      // Studio renders a representative mid-baseline so multiplier
      // changes are visible at scale.
      BASE_RADIUS: 24,
      BASE_AMPLITUDE: 90,
      BASE_PERIOD: 2.4,
      render({ ctx, w, h, t, mode }) {
        _studioBackdrop(ctx, w, h);
        const sf = _studioSizeFactor(h);
        const sizeScale = getTuning("global.objectSizeScale", 1);
        const radiusScale = getTuning("hazards.sawRadiusScale", 1);
        const speedScale = getTuning("hazards.sawSpeedScale", 1);
        const ampScale = getTuning("hazards.sawAmplitudeScale", 1);
        const r = this.BASE_RADIUS * sizeScale * radiusScale * sf;
        const amp = this.BASE_AMPLITUDE * ampScale * sf;
        const period = this.BASE_PERIOD / Math.max(0.05, speedScale);
        const cx = w * 0.42, cy = h * 0.5;

        // Path ghost — show how far the saw swings horizontally
        ctx.strokeStyle = "rgba(255, 110, 71, 0.45)";
        ctx.lineWidth = mode === "studio" ? 2 : 1.5;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(cx - amp, cy);
        ctx.lineTo(cx + amp, cy);
        ctx.stroke();
        ctx.setLineDash([]);

        // Endpoint handles (gold = grabbable in studio mode)
        const handleR = mode === "studio" ? 9 : 4;
        ctx.fillStyle = mode === "studio"
          ? "rgba(255, 222, 145, 0.92)"
          : "rgba(255, 110, 71, 0.7)";
        ctx.beginPath(); ctx.arc(cx - amp, cy, handleR, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(cx + amp, cy, handleR, 0, Math.PI * 2); ctx.fill();
        if (mode === "studio") {
          ctx.strokeStyle = "rgba(0, 0, 0, 0.55)";
          ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.arc(cx - amp, cy, handleR, 0, Math.PI * 2); ctx.stroke();
          ctx.beginPath(); ctx.arc(cx + amp, cy, handleR, 0, Math.PI * 2); ctx.stroke();
        }

        // Live oscillation phase
        const oscPhase = (t / period) * Math.PI * 2;
        const sawX = cx + Math.sin(oscPhase) * amp;
        const rotAngle = t * speedScale * 4;
        ctx.save();
        ctx.translate(sawX, cy);
        ctx.rotate(rotAngle);
        ctx.fillStyle = "#ff6e47";
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#ff8f72";
        const teeth = 8;
        for (let i = 0; i < teeth; i += 1) {
          const a = (i / teeth) * Math.PI * 2;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
          ctx.lineTo(Math.cos(a + 0.18) * r * 1.35, Math.sin(a + 0.18) * r * 1.35);
          ctx.lineTo(Math.cos(a + 0.36) * r, Math.sin(a + 0.36) * r);
          ctx.closePath();
          ctx.fill();
        }
        ctx.fillStyle = "rgba(0,0,0,0.45)";
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.22, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        // Studio-only: readout labels above + below the path
        if (mode === "studio") {
          _studioLabel(
            ctx,
            `±${(amp / sf).toFixed(0)}px swing (${ampScale.toFixed(2)}×)`,
            cx, cy - amp * 0 - handleR - 12 * sf,
          );
          _studioLabel(
            ctx,
            `r = ${(r / sf).toFixed(0)}px (${radiusScale.toFixed(2)}×) · ${period.toFixed(2)}s/cycle (${speedScale.toFixed(2)}×)`,
            cx, h - 12,
          );
        }
        // Player times a jump over the saw — arcs from left to right,
        // peaks above the saw's path height. Period synced to saw's
        // oscillation so the timing reads.
        const interactPeriod = period * 2;
        const interactPhase = (t % interactPeriod) / interactPeriod;
        const groundY = h * 0.82;
        const startX = cx - amp - 100 * sf;
        const endX = cx + amp + 100 * sf;
        let pxs, pys;
        if (interactPhase < 0.4) {
          // Approaching from the left
          const lt = interactPhase / 0.4;
          pxs = startX + lt * (cx - amp - 30 * sf - startX);
          pys = groundY;
        } else if (interactPhase < 0.75) {
          // Jump arc over the saw — peaks at ~120 px above ground
          const lt = (interactPhase - 0.4) / 0.35;
          pxs = (cx - amp - 30 * sf) + lt * ((cx + amp + 30 * sf) - (cx - amp - 30 * sf));
          pys = groundY - 130 * sf * Math.sin(lt * Math.PI);
        } else {
          const lt = (interactPhase - 0.75) / 0.25;
          pxs = (cx + amp + 30 * sf) + lt * (endX - (cx + amp + 30 * sf));
          pys = groundY;
        }
        _drawStudioPlayer(ctx, pxs, pys, sf);
      },
      studioHitTest({ mouseX, mouseY, w, h }) {
        const cx = w * 0.42, cy = h * 0.5;
        const sf = _studioSizeFactor(h);
        const ampScale = getTuning("hazards.sawAmplitudeScale", 1);
        const amp = this.BASE_AMPLITUDE * ampScale * sf;
        // Endpoint handles on the path are the drag affordance.
        const handles = [
          { kind: "saw-amp-left", x: cx - amp, y: cy },
          { kind: "saw-amp-right", x: cx + amp, y: cy },
        ];
        for (const handle of handles) {
          const dx = mouseX - handle.x;
          const dy = mouseY - handle.y;
          if (dx * dx + dy * dy < 14 * 14) return handle;
        }
        return null;
      },
      studioDrag({ mouseX, w, h }) {
        const cx = w * 0.42;
        const sf = _studioSizeFactor(h);
        const distFromCenter = Math.abs(mouseX - cx);
        const newScale = distFromCenter / (this.BASE_AMPLITUDE * sf);
        const control = TUNING_CONTROL_LOOKUP.get("hazards.sawAmplitudeScale");
        const clamped = clampControlValue(control, newScale);
        setTuning("hazards.sawAmplitudeScale", clamped);
        syncControlInputs("hazards.sawAmplitudeScale", clamped, "studio-drag");
      },
    },

    Laser: {
      render({ ctx, w, h, t, mode }) {
        _studioBackdrop(ctx, w, h);
        const sf = _studioSizeFactor(h);
        const sizeScale = getTuning("global.objectSizeScale", 1);
        const thickness = getTuning("hazards.laserThicknessScale", 1);
        const cycleSpeed = getTuning("hazards.laserCycleSpeedScale", 1);
        const lengthScale = getTuning("hazards.laserLengthScale", 1);
        const period = 2.4 / Math.max(0.05, cycleSpeed);
        const phase = (t % period) / period;
        const lineY = h * 0.5;
        // Beam length scales from a 64% reference span across the
        // canvas — at 1.0× the laser fills most of the studio width.
        const halfSpan = (w * 0.32) * lengthScale;
        const cx = w / 2;
        const lineX1 = cx - halfSpan;
        const lineX2 = cx + halfSpan;
        // 3 phases: idle (warning), active (kills), cooldown
        let warning = 0, active = 0;
        if (phase < 0.4) warning = phase / 0.4;
        else if (phase < 0.7) active = 1;
        else { warning = 0; active = 0; }
        // Warning
        if (warning > 0) {
          ctx.strokeStyle = `rgba(255, 90, 90, ${0.18 + warning * 0.4})`;
          ctx.lineWidth = 1.5 * sf;
          ctx.setLineDash([6, 6]);
          ctx.beginPath();
          ctx.moveTo(lineX1, lineY);
          ctx.lineTo(lineX2, lineY);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        // Active beam
        if (active > 0) {
          ctx.strokeStyle = "#ff4a4a";
          ctx.lineWidth = 6 * sizeScale * thickness * sf;
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(lineX1, lineY);
          ctx.lineTo(lineX2, lineY);
          ctx.stroke();
          ctx.strokeStyle = "#ffdfdf";
          ctx.lineWidth = 1.6 * sizeScale * thickness * sf;
          ctx.beginPath();
          ctx.moveTo(lineX1, lineY);
          ctx.lineTo(lineX2, lineY);
          ctx.stroke();
        }
        // Endpoint emitters
        ctx.fillStyle = "#9c3030";
        ctx.fillRect(lineX1 - 4 * sf, lineY - 8 * sf, 6 * sf, 16 * sf);
        ctx.fillRect(lineX2 - 2 * sf, lineY - 8 * sf, 6 * sf, 16 * sf);
        // Player times their cross — waits during warning + active,
        // sprints through during cooldown. Loop tied to the laser
        // cycle so the timing demo is faithful.
        const groundY = h * 0.82;
        let pxL, pyL;
        if (phase < 0.4) {
          // Waiting on the left during warning
          pxL = w * 0.12 + Math.sin(t * 4) * 2 * sf; // small bob (anticipation)
          pyL = groundY;
        } else if (phase < 0.7) {
          // Beam hot — still waiting (cannot pass)
          pxL = w * 0.12;
          pyL = groundY;
        } else {
          // Cooldown — sprint through
          const lt = (phase - 0.7) / 0.3;
          pxL = w * 0.12 + lt * (w * 0.78);
          pyL = groundY;
        }
        _drawStudioPlayer(ctx, pxL, pyL, sf);
        if (mode === "studio") {
          _studioLabel(
            ctx,
            phase < 0.4 ? "WARNING" : phase < 0.7 ? "ACTIVE" : "COOLDOWN",
            w / 2, lineY - 30 * sf,
          );
          _studioLabel(ctx, `${period.toFixed(2)}s cycle`, w / 2, h - 14);
        }
      },
    },

    "Oscillating Spike": {
      // Spike-block in-game baseline: amp ~22..58 px (random), now
      // multiplied by oscSpikeAmplitudeScale instead of sizeScale.
      // Studio anchors at 60 px so the path is always visible.
      BASE_AMPLITUDE: 60,
      render({ ctx, w, h, t, mode }) {
        _studioBackdrop(ctx, w, h);
        const sf = _studioSizeFactor(h);
        const sizeScale = getTuning("global.objectSizeScale", 1);
        const sizeMul = getTuning("hazards.oscSpikeSizeScale", 1);
        const speedScale = getTuning("hazards.oscSpikeSpeedScale", 1);
        const ampScale = getTuning("hazards.oscSpikeAmplitudeScale", 1);
        const platW = 110 * sf, platH = 14 * sf;
        const cx = w * 0.42, cy = h * 0.78;
        _studioReferencePlatform(ctx, cx, cy - platH / 2, platW, platH);
        const blockW = 36 * sizeScale * sizeMul * sf;
        const blockH = 12 * sizeScale * sizeMul * sf;
        const period = 1.6 / Math.max(0.05, speedScale);
        const phase = (t / period) * Math.PI * 2;
        const oscRange = this.BASE_AMPLITUDE * ampScale * sf;
        const anchorY = cy - platH - 64 * sf; // mid-height for the path
        const offsetY = Math.sin(phase) * oscRange;
        const blockY = anchorY + offsetY;

        // Path ghost — vertical line + endpoint handles showing extent
        ctx.strokeStyle = "rgba(240, 108, 94, 0.45)";
        ctx.lineWidth = mode === "studio" ? 2 : 1.5;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(cx, anchorY - oscRange);
        ctx.lineTo(cx, anchorY + oscRange);
        ctx.stroke();
        ctx.setLineDash([]);
        const handleR = mode === "studio" ? 9 : 4;
        ctx.fillStyle = mode === "studio"
          ? "rgba(255, 222, 145, 0.92)"
          : "rgba(240, 108, 94, 0.7)";
        ctx.beginPath(); ctx.arc(cx, anchorY - oscRange, handleR, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(cx, anchorY + oscRange, handleR, 0, Math.PI * 2); ctx.fill();
        if (mode === "studio") {
          ctx.strokeStyle = "rgba(0, 0, 0, 0.55)";
          ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.arc(cx, anchorY - oscRange, handleR, 0, Math.PI * 2); ctx.stroke();
          ctx.beginPath(); ctx.arc(cx, anchorY + oscRange, handleR, 0, Math.PI * 2); ctx.stroke();
        }

        // Spike block
        ctx.fillStyle = "#f06c5e";
        ctx.fillRect(cx - blockW / 2, blockY, blockW, blockH);
        ctx.fillStyle = "#ffe1c6";
        for (let i = -2; i <= 2; i += 1) {
          const sx = cx + i * (blockW / 5);
          ctx.beginPath();
          ctx.moveTo(sx - blockW * 0.08, blockY + blockH);
          ctx.lineTo(sx, blockY + blockH + blockH * 0.45);
          ctx.lineTo(sx + blockW * 0.08, blockY + blockH);
          ctx.fill();
        }
        // Player approaches the platform from the left, waits while
        // spike is low, slides under when spike is high. Loops on
        // the same period so the dodge timing reads.
        const interactPhase = (t / period) % 1;
        let pxsp, pysp;
        const platTop = cy - platH / 2;
        if (interactPhase < 0.4) {
          // Approaching from the left, pauses near the platform edge
          const lt = interactPhase / 0.4;
          pxsp = cx - platW - 10 * sf + lt * (platW * 0.7);
          pysp = platTop;
        } else if (interactPhase < 0.55) {
          // Waiting at the platform edge while spike is low
          pxsp = cx - platW * 0.3;
          pysp = platTop;
        } else if (interactPhase < 0.85) {
          // Sprint across while spike is high (top of bob)
          const lt = (interactPhase - 0.55) / 0.3;
          pxsp = cx - platW * 0.3 + lt * platW * 0.6;
          pysp = platTop;
        } else {
          const lt = (interactPhase - 0.85) / 0.15;
          pxsp = cx + platW * 0.3 + lt * 60 * sf;
          pysp = platTop;
        }
        _drawStudioPlayer(ctx, pxsp, pysp, sf);
        if (mode === "studio") {
          _studioLabel(
            ctx,
            `±${(oscRange / sf).toFixed(0)}px bob (${ampScale.toFixed(2)}×) · ${period.toFixed(2)}s/cycle (${speedScale.toFixed(2)}×)`,
            w / 2, h - 12,
          );
        }
      },
      studioHitTest({ mouseX, mouseY, w, h }) {
        const cx = w * 0.42, cy = h * 0.78;
        const sf = _studioSizeFactor(h);
        const platH = 14 * sf;
        const anchorY = cy - platH - 64 * sf;
        const ampScale = getTuning("hazards.oscSpikeAmplitudeScale", 1);
        const oscRange = this.BASE_AMPLITUDE * ampScale * sf;
        const handles = [
          { kind: "spike-amp-up", x: cx, y: anchorY - oscRange },
          { kind: "spike-amp-down", x: cx, y: anchorY + oscRange },
        ];
        for (const handle of handles) {
          const dx = mouseX - handle.x;
          const dy = mouseY - handle.y;
          if (dx * dx + dy * dy < 14 * 14) return handle;
        }
        return null;
      },
      studioDrag({ mouseY, w, h }) {
        const cx = w * 0.42, cy = h * 0.78;
        const sf = _studioSizeFactor(h);
        const platH = 14 * sf;
        const anchorY = cy - platH - 64 * sf;
        const distFromAnchor = Math.abs(mouseY - anchorY);
        const newScale = distFromAnchor / (this.BASE_AMPLITUDE * sf);
        const control = TUNING_CONTROL_LOOKUP.get("hazards.oscSpikeAmplitudeScale");
        const clamped = clampControlValue(control, newScale);
        setTuning("hazards.oscSpikeAmplitudeScale", clamped);
        syncControlInputs("hazards.oscSpikeAmplitudeScale", clamped, "studio-drag");
      },
    },

    Firebar: {
      BASE_LENGTH: 70,
      render({ ctx, w, h, t, mode }) {
        _studioBackdrop(ctx, w, h);
        const sf = _studioSizeFactor(h);
        const sizeScale = getTuning("global.objectSizeScale", 1);
        const lengthScale = getTuning("hazards.firebarLengthScale", 1);
        const speedScale = getTuning("hazards.firebarSpeedScale", 1);
        const cx = w * 0.42, cy = h * 0.5;
        const length = this.BASE_LENGTH * sizeScale * lengthScale * sf;
        const angle = t * speedScale * 1.4;
        // Hub
        ctx.fillStyle = "#ffd098";
        ctx.beginPath();
        ctx.arc(cx, cy, 5 * sf, 0, Math.PI * 2);
        ctx.fill();
        // Bar
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(angle);
        ctx.strokeStyle = "#ff9a5a";
        ctx.lineWidth = 7 * sizeScale * sf;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(length, 0);
        ctx.stroke();
        // Embers along the bar
        for (let i = 0.2; i <= 1; i += 0.2) {
          ctx.fillStyle = i > 0.6 ? "#ff5f39" : "#ffb87a";
          ctx.beginPath();
          ctx.arc(length * i, 0, 3 * sizeScale * sf, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
        if (mode === "studio") {
          // Drag handle on the rotating tip
          const tipX = cx + Math.cos(angle) * length;
          const tipY = cy + Math.sin(angle) * length;
          ctx.fillStyle = "rgba(255, 222, 145, 0.92)";
          ctx.beginPath();
          ctx.arc(tipX, tipY, 9 * sf, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = "rgba(0,0,0,0.55)";
          ctx.lineWidth = 1.5;
          ctx.stroke();
          _studioLabel(ctx, `Length ${length.toFixed(0)} px (${lengthScale.toFixed(2)}×)`, cx, h - 14);
        }
        // Player times their cross past the firebar — runs in from
        // the right, waits when bar is pointing at them, sprints when
        // bar is on the far side.
        const groundY = h * 0.82;
        const period = (Math.PI * 2) / Math.max(0.05, speedScale * 1.4);
        const phase = (t % period) / period;
        // Bar is "safe to cross" when angle has bar pointing left
        // (cos(angle) < 0). We use the phase 0..1 of the period.
        let pxFB, pyFB;
        if (phase < 0.45) {
          // Waiting on the right side
          pxFB = w * 0.86 + Math.sin(t * 4) * 2 * sf;
          pyFB = groundY;
        } else if (phase < 0.85) {
          // Sprint past the bar
          const lt = (phase - 0.45) / 0.4;
          pxFB = w * 0.86 - lt * (w * 0.78);
          pyFB = groundY;
        } else {
          // Reset / loop position back from the right
          pxFB = w * 0.08;
          pyFB = groundY;
        }
        _drawStudioPlayer(ctx, pxFB, pyFB, sf);
      },
      studioHitTest({ mouseX, mouseY, w, h }) {
        const cx = w * 0.42, cy = h * 0.5;
        const sf = _studioSizeFactor(h);
        const sizeScale = getTuning("global.objectSizeScale", 1);
        const lengthScale = getTuning("hazards.firebarLengthScale", 1);
        const speedScale = getTuning("hazards.firebarSpeedScale", 1);
        const length = this.BASE_LENGTH * sizeScale * lengthScale * sf;
        // The tip moves over time; widen the hit zone (anywhere on a
        // circle of radius=length) so the drag is forgiving.
        const dist = Math.sqrt((mouseX - cx) ** 2 + (mouseY - cy) ** 2);
        if (Math.abs(dist - length) < 18) return { kind: "firebar-tip" };
        return null;
      },
      studioDrag({ mouseX, mouseY, w, h }) {
        const cx = w * 0.42, cy = h * 0.5;
        const sf = _studioSizeFactor(h);
        const sizeScale = getTuning("global.objectSizeScale", 1);
        const dist = Math.sqrt((mouseX - cx) ** 2 + (mouseY - cy) ** 2);
        const newScale = dist / (this.BASE_LENGTH * sizeScale * sf);
        const control = TUNING_CONTROL_LOOKUP.get("hazards.firebarLengthScale");
        const clamped = clampControlValue(control, newScale);
        setTuning("hazards.firebarLengthScale", clamped);
        syncControlInputs("hazards.firebarLengthScale", clamped, "studio-drag");
      },
    },

    Patroller: {
      render({ ctx, w, h, t, mode }) {
        _studioBackdrop(ctx, w, h);
        const sf = _studioSizeFactor(h);
        const sizeScale = getTuning("global.objectSizeScale", 1);
        const speedScale = getTuning("enemies.patrollerSpeedScale", 1);
        const platW = 220 * sf, platH = 14 * sf;
        const cx = w * 0.42, cy = h * 0.55;
        _studioReferencePlatform(ctx, cx, cy - platH / 2, platW, platH);
        const period = 4 / Math.max(0.05, speedScale);
        const phase = (t % period) / period;
        const xOffset = Math.sin(phase * Math.PI * 2) * (platW * 0.4);
        const enemyR = 12 * sizeScale * sf;
        const ex = cx + xOffset, ey = cy - platH / 2 - enemyR;
        ctx.fillStyle = "#ffa85f";
        ctx.beginPath();
        ctx.arc(ex, ey, enemyR, 0, Math.PI * 2);
        ctx.fill();
        // Eye, looking in direction of movement
        const facing = Math.cos(phase * Math.PI * 2);
        ctx.fillStyle = "#fff";
        ctx.beginPath();
        ctx.arc(ex + facing * enemyR * 0.3, ey - enemyR * 0.18, enemyR * 0.18, 0, Math.PI * 2);
        ctx.fill();
        // Player approaches and times a hop over the patroller as
        // they cross paths.
        const interactPhase = (t % (period * 0.5)) / (period * 0.5);
        const platTop = cy - platH / 2;
        let pxP, pyP;
        if (interactPhase < 0.3) {
          const lt = interactPhase / 0.3;
          pxP = cx - platW * 0.6 + lt * platW * 0.3;
          pyP = platTop;
        } else if (interactPhase < 0.65) {
          // Hop arc
          const lt = (interactPhase - 0.3) / 0.35;
          pxP = cx - platW * 0.3 + lt * platW * 0.55;
          pyP = platTop - 70 * sf * Math.sin(lt * Math.PI);
        } else {
          const lt = (interactPhase - 0.65) / 0.35;
          pxP = cx + platW * 0.25 + lt * platW * 0.4;
          pyP = platTop;
        }
        _drawStudioPlayer(ctx, pxP, pyP, sf);
        if (mode === "studio") {
          _studioLabel(ctx, `Patrols ${platW.toFixed(0)} px in ${period.toFixed(2)}s — hop over them`, w / 2, h - 14);
        }
      },
    },

    Jumper: {
      render({ ctx, w, h, t, mode }) {
        _studioBackdrop(ctx, w, h);
        const sf = _studioSizeFactor(h);
        const sizeScale = getTuning("global.objectSizeScale", 1);
        const speedScale = getTuning("enemies.jumperSpeedScale", 1);
        const platW = 110 * sf, platH = 14 * sf;
        const cx = w * 0.42, cy = h * 0.62;
        _studioReferencePlatform(ctx, cx, cy - platH / 2, platW, platH);
        const period = 1.6 / Math.max(0.05, speedScale);
        const phase = (t % period) / period;
        const jumpHeight = 56 * sizeScale * sf;
        const lift = Math.sin(phase * Math.PI) * jumpHeight;
        const enemyR = 12 * sizeScale * sf;
        const ey = cy - platH / 2 - enemyR - lift;
        ctx.fillStyle = "#f579a2";
        ctx.beginPath();
        ctx.arc(cx, ey, enemyR, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "#ffd8e6";
        ctx.lineWidth = 1.6 * sf;
        ctx.beginPath();
        ctx.moveTo(cx - enemyR * 0.5, ey + enemyR * 0.4);
        ctx.lineTo(cx - enemyR * 0.9, ey + enemyR * 1.2);
        ctx.moveTo(cx + enemyR * 0.5, ey + enemyR * 0.4);
        ctx.lineTo(cx + enemyR * 0.9, ey + enemyR * 1.2);
        ctx.stroke();
        // Player approaches from the left; times their pass under
        // the jumper while it's at the apex of its bounce.
        const interactPhase = (t % (period * 1.5)) / (period * 1.5);
        const platTop = cy - platH / 2;
        let pxJ, pyJ;
        if (interactPhase < 0.4) {
          const lt = interactPhase / 0.4;
          pxJ = cx - platW - 10 * sf + lt * (platW * 0.7);
          pyJ = platTop;
        } else if (interactPhase < 0.55) {
          // Wait while jumper lands and prepares to jump again
          pxJ = cx - platW * 0.3;
          pyJ = platTop;
        } else if (interactPhase < 0.85) {
          // Sprint underneath while jumper is airborne
          const lt = (interactPhase - 0.55) / 0.3;
          pxJ = cx - platW * 0.3 + lt * platW * 0.6;
          pyJ = platTop;
        } else {
          const lt = (interactPhase - 0.85) / 0.15;
          pxJ = cx + platW * 0.3 + lt * 50 * sf;
          pyJ = platTop;
        }
        _drawStudioPlayer(ctx, pxJ, pyJ, sf);
        if (mode === "studio") {
          _studioLabel(ctx, `Jumps every ${period.toFixed(2)}s — slip past at the apex`, w / 2, h - 14);
        }
      },
    },

    Shooter: {
      render({ ctx, w, h, t, mode }) {
        _studioBackdrop(ctx, w, h);
        const sf = _studioSizeFactor(h);
        const sizeScale = getTuning("global.objectSizeScale", 1);
        const cadence = getTuning("enemies.shooterCadenceScale", 1);
        const projSpeed = getTuning("enemies.shooterProjectileSpeedScale", 1);
        const projR = getTuning("enemies.projectileRadiusScale", 1);
        const platW = 90 * sf, platH = 14 * sf;
        const cx = w * 0.28, cy = h * 0.55;
        _studioReferencePlatform(ctx, cx, cy - platH / 2, platW, platH);
        const enemyR = 13 * sizeScale * sf;
        const ey = cy - platH / 2 - enemyR;
        ctx.fillStyle = "#bfa4ff";
        ctx.beginPath();
        ctx.arc(cx, ey, enemyR, 0, Math.PI * 2);
        ctx.fill();
        // Aim arc indicator
        ctx.strokeStyle = "rgba(255, 217, 217, 0.4)";
        ctx.lineWidth = 1.2 * sf;
        ctx.beginPath();
        ctx.arc(cx, ey, enemyR * 1.6, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = "#fff";
        ctx.beginPath();
        ctx.arc(cx + enemyR * 0.3, ey - enemyR * 0.18, enemyR * 0.18, 0, Math.PI * 2);
        ctx.fill();
        // Periodic projectile
        const period = 2.5 / Math.max(0.05, cadence);
        const phase = (t % period) / period;
        const flyDist = (w * 0.6) * Math.min(1, phase * (projSpeed * 1.4 + 0.4));
        if (phase < 0.95) {
          ctx.fillStyle = "#ffd2d2";
          ctx.beginPath();
          ctx.arc(cx + enemyR + flyDist, ey, 5.5 * projR * sf, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = "#ff6c6c";
          ctx.lineWidth = 1.4 * sf;
          ctx.stroke();
        }
        // Player on the right side timed their movement to dodge —
        // jumps over the projectile as it crosses their position.
        const groundY = h * 0.82;
        let pxSh, pySh;
        // Sync to the projectile's flight: when projectile reaches
        // ~3/4 across the canvas, player should be at jump apex.
        if (phase < 0.55) {
          // Standing right side, watching for the shot
          pxSh = w * 0.78 + Math.sin(t * 4) * 2 * sf;
          pySh = groundY;
        } else if (phase < 0.8) {
          // Jump arc — peak coincides with projectile passing under
          const lt = (phase - 0.55) / 0.25;
          pxSh = w * 0.78;
          pySh = groundY - 70 * sf * Math.sin(lt * Math.PI);
        } else {
          // Land
          pxSh = w * 0.78;
          pySh = groundY;
        }
        _drawStudioPlayer(ctx, pxSh, pySh, sf);
        if (mode === "studio") {
          _studioLabel(ctx, `Fires every ${period.toFixed(2)}s — jump the projectile`, w / 2, h - 14);
        }
      },
    },

    Chaser: {
      render({ ctx, w, h, t, mode }) {
        _studioBackdrop(ctx, w, h);
        const sf = _studioSizeFactor(h);
        const sizeScale = getTuning("global.objectSizeScale", 1);
        const speedScale = getTuning("enemies.chaserSpeedScale", 1);
        // Chaser bobs and steers toward an imaginary player target
        const enemyR = 13 * sizeScale * sf;
        const period = 3.5 / Math.max(0.05, speedScale);
        const phase = (t % period) / period;
        // Path traces an oval around the player
        const playerX = w * 0.78, playerY = h * 0.7;
        const orbitR = 100 * sf;
        const ex = playerX + Math.cos(phase * Math.PI * 2 - Math.PI) * orbitR;
        const ey = playerY + Math.sin(phase * Math.PI * 2 - Math.PI) * orbitR * 0.6;
        ctx.fillStyle = "#ff7f63";
        ctx.beginPath();
        ctx.arc(ex, ey, enemyR, 0, Math.PI * 2);
        ctx.fill();
        // Trail
        ctx.strokeStyle = "rgba(255, 212, 202, 0.4)";
        ctx.lineWidth = 1.4 * sf;
        ctx.beginPath();
        for (let i = 0; i < 24; i += 1) {
          const tp = phase - i * 0.012;
          const tx = playerX + Math.cos(tp * Math.PI * 2 - Math.PI) * orbitR;
          const ty = playerY + Math.sin(tp * Math.PI * 2 - Math.PI) * orbitR * 0.6;
          if (i === 0) ctx.moveTo(tx, ty); else ctx.lineTo(tx, ty);
        }
        ctx.stroke();
        _drawStudioPlayer(ctx, playerX, playerY, sf);
        if (mode === "studio") {
          _studioLabel(ctx, `Pursuit speed ${speedScale.toFixed(2)}× — outrun by leveraging height`, w / 2, h - 14);
        }
      },
    },

    "Enemy Projectile": {
      render({ ctx, w, h, t, mode }) {
        _studioBackdrop(ctx, w, h);
        const sf = _studioSizeFactor(h);
        const sizeScale = getTuning("global.objectSizeScale", 1);
        const projR = getTuning("enemies.projectileRadiusScale", 1);
        const speedScale = getTuning("enemies.shooterProjectileSpeedScale", 1);
        const period = 2.4 / Math.max(0.05, speedScale);
        const phase = (t % period) / period;
        const startX = w * 0.18, endX = w * 0.78;
        const projX = startX + (endX - startX) * phase;
        const lineY = h * 0.55;
        // Trail
        ctx.strokeStyle = "rgba(255, 108, 108, 0.45)";
        ctx.lineWidth = 1.2 * sf;
        ctx.beginPath();
        ctx.moveTo(startX, lineY);
        ctx.lineTo(projX, lineY);
        ctx.stroke();
        // Projectile
        const r = 6 * sizeScale * projR * sf;
        ctx.fillStyle = "#ffd2d2";
        ctx.beginPath();
        ctx.arc(projX, lineY, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "#ff6c6c";
        ctx.lineWidth = 1.5 * sf;
        ctx.stroke();
        // Player on the right times a jump as the projectile arrives.
        const groundY = h * 0.82;
        let pxEP, pyEP;
        // Projectile reaches w*0.78 at phase ≈ (0.78-0.18)/(0.78-0.18) = 1
        // So peak the jump when phase is around 0.92 (matching projX
        // arrival at the player's x).
        if (phase < 0.78) {
          pxEP = w * 0.86 + Math.sin(t * 4) * 2 * sf;
          pyEP = groundY;
        } else if (phase < 0.96) {
          const lt = (phase - 0.78) / 0.18;
          pxEP = w * 0.86;
          pyEP = groundY - 65 * sf * Math.sin(lt * Math.PI);
        } else {
          pxEP = w * 0.86;
          pyEP = groundY;
        }
        _drawStudioPlayer(ctx, pxEP, pyEP, sf);
        if (mode === "studio") {
          _studioLabel(ctx, `r ${r.toFixed(0)} px (${projR.toFixed(2)}×) · ${speedScale.toFixed(2)}× speed — jump it`, w / 2, h - 14);
        }
      },
    },
  };

  // Studio runtime state — one shared rAF loop drives every visible
  // thumbnail canvas + the open Studio modal (if any). Keeping it
  // module-scoped so we don't leak loops on panel close/reopen.
  const _studioState = {
    loopId: null,
    startTime: 0,
    modalEl: null,
    modalCanvas: null,
    modalCtx: null,
    modalObject: null,
    dragHandle: null,
  };

  function _studioRenderFrame() {
    if (!_studioState.modalCtx || !_studioState.modalObject) {
      _studioState.loopId = null;
      return;
    }
    const now = performance.now();
    const t = (now - _studioState.startTime) / 1000;
    const renderer = STUDIO_RENDERERS[_studioState.modalObject];
    if (renderer) {
      renderer.render({
        ctx: _studioState.modalCtx,
        w: _studioState.modalCanvas.width,
        h: _studioState.modalCanvas.height,
        t,
        mode: "studio",
      });
    }
    _studioState.loopId = requestAnimationFrame(_studioRenderFrame);
  }

  function startStudioLoop() {
    if (_studioState.loopId != null) return;
    _studioState.startTime = performance.now();
    _studioState.loopId = requestAnimationFrame(_studioRenderFrame);
  }

  function stopStudioLoop() {
    if (_studioState.loopId != null) {
      cancelAnimationFrame(_studioState.loopId);
      _studioState.loopId = null;
    }
  }

  function _ensureStudioModal() {
    if (_studioState.modalEl) return _studioState.modalEl;
    const wrap = document.createElement("div");
    wrap.id = "object-studio-modal";
    wrap.style.cssText = `
      position: fixed; inset: 0; z-index: 11; display: none;
      background: rgba(6, 14, 28, 0.78); backdrop-filter: blur(6px);
      align-items: center; justify-content: center;
    `;
    wrap.innerHTML = `
      <div class="studio-shell" style="
        width: min(86vw, 1100px); max-height: 90vh; display: grid;
        grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr);
        gap: 0; background: rgba(10, 22, 40, 0.97);
        border: 1px solid rgba(255,255,255,0.18); border-radius: 0.95rem;
        overflow: hidden; box-shadow: 0 18px 56px rgba(0,0,0,0.45);
        color: #f0f6ff; font: 13px/1.4 'Trebuchet MS', sans-serif;
      ">
        <section style="padding: 0.85rem 0.95rem; display: flex; flex-direction: column; gap: 0.6rem;">
          <header style="display:flex; align-items:flex-start; justify-content:space-between; gap:.6rem">
            <div>
              <p style="margin:0;font-size:.7rem;letter-spacing:.08em;text-transform:uppercase;opacity:.6">Edit</p>
              <h2 id="studio-title" style="margin:.05rem 0 0;font-size:1.05rem;letter-spacing:.02em">—</h2>
              <p id="studio-subtitle" style="margin:.15rem 0 0;font-size:.78rem;opacity:.78;max-width:42ch">—</p>
            </div>
            <div style="display:flex;gap:.35rem;flex-wrap:wrap;justify-content:flex-end">
              <button id="studio-reset" type="button" title="Revert this object's properties to factory defaults" style="
                border: 1px solid rgba(255,255,255,0.28); background: rgba(255,255,255,0.06);
                color: inherit; padding: .32rem .72rem; border-radius: 999px;
                font: 600 11px/1.2 'Trebuchet MS', sans-serif; cursor: pointer;
              ">↺ Reset to defaults</button>
              <button id="studio-save" type="button" style="
                border: 1px solid rgba(255, 222, 145, 0.55); background: rgba(255, 222, 145, 0.22);
                color: #ffe8b3; padding: .32rem .9rem; border-radius: 999px;
                font: 700 11px/1.2 'Trebuchet MS', sans-serif; cursor: pointer;
              ">💾 Save</button>
              <button id="studio-close" type="button" style="
                border: 1px solid rgba(255,255,255,0.28); background: rgba(255,255,255,0.08);
                color: inherit; padding: .32rem .72rem; border-radius: 999px;
                font: 600 11px/1.2 'Trebuchet MS', sans-serif; cursor: pointer;
              ">Close ✕</button>
            </div>
          </header>
          <div id="studio-canvas-wrap" style="
            flex: 1; min-height: 0; border-radius: 0.55rem; overflow: hidden;
            border: 1px solid rgba(255,255,255,0.12); position: relative;
            cursor: default;
          ">
            <canvas id="studio-canvas" style="display:block;width:100%;height:100%"></canvas>
          </div>
          <p style="margin:0;font-size:.74rem;opacity:.62">
            Drag the gold endpoint handles to set amplitude. The character beside the object is shown at in-game scale for size reference.
          </p>
        </section>
        <aside id="studio-controls" style="
          padding: 0.85rem 0.95rem; border-left: 1px solid rgba(255,255,255,0.1);
          background: rgba(0,0,0,0.18); overflow: auto;
        ">
          <p style="margin:0 0 .5rem; font-size:.74rem; letter-spacing:.06em; text-transform:uppercase; opacity:.72">Properties</p>
          <div id="studio-properties"></div>
          <p id="studio-feedback" style="
            margin:.6rem 0 0; font-size:.76rem; opacity:0; transition: opacity 240ms ease;
            color:#94e0a8;
          ">—</p>
        </aside>
      </div>
    `;
    document.body.appendChild(wrap);
    _studioState.modalEl = wrap;
    _studioState.modalCanvas = wrap.querySelector("#studio-canvas");
    _studioState.modalCtx = _studioState.modalCanvas.getContext("2d");

    wrap.querySelector("#studio-close").addEventListener("click", closeStudio);
    wrap.querySelector("#studio-save").addEventListener("click", () => {
      // Auto-save already runs on every drag/slider change, so Save
      // is functionally a confirmation. Surface that with a brief
      // feedback line so the dev knows the values are committed.
      _flashStudioFeedback("✓ Saved");
    });
    wrap.querySelector("#studio-reset").addEventListener("click", studioResetCurrentObject);
    wrap.addEventListener("click", (e) => { if (e.target === wrap) closeStudio(); });

    // Mouse interaction on the canvas — drag handles.
    const canvas = _studioState.modalCanvas;
    const wrapEl = wrap.querySelector("#studio-canvas-wrap");
    function localCoords(ev) {
      const rect = canvas.getBoundingClientRect();
      // Translate display-space (CSS pixels) to backing-store pixels.
      const sx = canvas.width / rect.width;
      const sy = canvas.height / rect.height;
      return { x: (ev.clientX - rect.left) * sx, y: (ev.clientY - rect.top) * sy };
    }
    canvas.addEventListener("mousemove", (ev) => {
      const renderer = STUDIO_RENDERERS[_studioState.modalObject];
      if (!renderer) return;
      const { x, y } = localCoords(ev);
      const hovered = renderer.studioHitTest?.({
        mouseX: x, mouseY: y, w: canvas.width, h: canvas.height,
      });
      wrapEl.style.cursor = hovered || _studioState.dragHandle ? "grab" : "default";
      if (_studioState.dragHandle) {
        wrapEl.style.cursor = "grabbing";
        renderer.studioDrag?.({
          handle: _studioState.dragHandle, mouseX: x, mouseY: y,
          w: canvas.width, h: canvas.height,
        });
      }
    });
    canvas.addEventListener("mousedown", (ev) => {
      const renderer = STUDIO_RENDERERS[_studioState.modalObject];
      if (!renderer) return;
      const { x, y } = localCoords(ev);
      const hit = renderer.studioHitTest?.({
        mouseX: x, mouseY: y, w: canvas.width, h: canvas.height,
      });
      if (hit) {
        _studioState.dragHandle = hit;
        ev.preventDefault();
      }
    });
    window.addEventListener("mouseup", () => {
      if (_studioState.dragHandle) _studioState.dragHandle = null;
    });
    window.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && _studioState.modalEl?.style.display === "flex") {
        closeStudio();
        ev.stopPropagation();
      }
    }, true);

    return wrap;
  }

  function _flashStudioFeedback(text) {
    const el = _studioState.modalEl?.querySelector("#studio-feedback");
    if (!el) return;
    el.textContent = text;
    el.style.opacity = "1";
    clearTimeout(_studioState.feedbackTimer);
    _studioState.feedbackTimer = setTimeout(() => {
      if (el) el.style.opacity = "0";
    }, 1400);
  }

  // Per-object factory reset — walks this object's tuning paths and
  // restores each to the value baked into DEFAULT_TUNING. Other
  // objects are untouched. After resetting, repaints the modal's
  // properties pane so the inputs show the new values.
  function studioResetCurrentObject() {
    const name = _studioState.modalObject;
    if (!name) return;
    const paths = OBJECT_EDITOR_PATHS[name] ?? [];
    if (paths.length === 0) {
      _flashStudioFeedback("No properties to reset");
      return;
    }
    let resetCount = 0;
    for (const path of paths) {
      const segs = path.split(".");
      let ref = DEFAULT_TUNING;
      for (const seg of segs) {
        if (ref == null || typeof ref !== "object") { ref = undefined; break; }
        ref = ref[seg];
      }
      if (typeof ref === "number") {
        setTuning(path, ref);
        syncControlInputs(path, ref, "studio-reset");
        resetCount += 1;
      }
    }
    // Also sync the main panel rows in case the dev opens the modal
    // again or scrolls back to the same card.
    syncTunerPanelToTuning();
    _flashStudioFeedback(`↺ Reset ${resetCount} propert${resetCount === 1 ? "y" : "ies"} to defaults`);
  }

  // Draw the player character at in-game scale next to the previewed
  // object so devs can judge object size against player size. Used
  // by every renderer that wants a scale reference.
  function _drawStudioPlayer(ctx, x, y, sizeFactor) {
    const w = PLAYER_WIDTH * sizeFactor;
    const h = PLAYER_HEIGHT * sizeFactor;
    // Body
    ctx.fillStyle = "#c44a4a";
    ctx.fillRect(x - w / 2, y - h, w, h);
    // Cheek shadow tone
    ctx.fillStyle = "rgba(0, 0, 0, 0.18)";
    ctx.fillRect(x - w / 2, y - h * 0.18, w, h * 0.18);
    // Eyes
    ctx.fillStyle = "rgba(0, 0, 0, 0.85)";
    const eyeR = Math.max(1.4, w * 0.085);
    ctx.beginPath();
    ctx.arc(x - w * 0.18, y - h * 0.7, eyeR, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x + w * 0.18, y - h * 0.7, eyeR, 0, Math.PI * 2);
    ctx.fill();
    // Eye-glints
    ctx.fillStyle = "rgba(255,255,255,0.9)";
    ctx.beginPath();
    ctx.arc(x - w * 0.18 + eyeR * 0.35, y - h * 0.7 - eyeR * 0.25, eyeR * 0.35, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x + w * 0.18 + eyeR * 0.35, y - h * 0.7 - eyeR * 0.25, eyeR * 0.35, 0, Math.PI * 2);
    ctx.fill();
  }

  function _resizeStudioCanvas() {
    const canvas = _studioState.modalCanvas;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    // Keep backing store at a fixed reference resolution so renderer
    // baselines (BASE_AMPLITUDE etc.) translate consistently regardless
    // of the user's window size. CSS scales it to fit.
    canvas.width = Math.max(640, Math.min(1280, Math.round(rect.width * 1.5)));
    canvas.height = Math.max(360, Math.min(720, Math.round(rect.height * 1.5)));
  }

  function _renderStudioPropertiesPane(objectName) {
    const pane = _studioState.modalEl?.querySelector("#studio-properties");
    if (!pane) return;
    const paths = OBJECT_EDITOR_PATHS[objectName] ?? [];
    const controls = paths
      .map((p) => TUNING_CONTROL_LOOKUP.get(p))
      .filter(Boolean);
    if (controls.length === 0) {
      pane.innerHTML = `<p style="opacity:.55;font-style:italic">No object-specific tuning paths yet.</p>`;
      return;
    }
    pane.innerHTML = `<div class="tuner-rows">${controls.map(buildControlRowMarkup).join("")}</div>`;
    // Wire the same input handlers the main panel uses so values write
    // through to the shared tuning system + sync across surfaces.
    pane.querySelectorAll(".tuner-range").forEach((el) => {
      el.addEventListener("input", (ev) => {
        onTunerInput(ev.currentTarget.dataset.path, ev.currentTarget.value, "tuner-range");
      });
    });
    pane.querySelectorAll(".tuner-number").forEach((el) => {
      el.addEventListener("change", (ev) => {
        onTunerInput(ev.currentTarget.dataset.path, ev.currentTarget.value, "tuner-number");
      });
    });
  }

  function openStudio(objectName) {
    if (!STUDIO_RENDERERS[objectName]) {
      showDevToast(`No Studio renderer for '${objectName}' yet`);
      return;
    }
    const wrap = _ensureStudioModal();
    _studioState.modalObject = objectName;
    wrap.style.display = "flex";
    _resizeStudioCanvas();
    // Title + description from the legend catalog
    const entry = OBJECT_LEGEND_SECTIONS
      .flatMap((s) => s.entries)
      .find((e) => e.name === objectName);
    wrap.querySelector("#studio-title").textContent = objectName;
    wrap.querySelector("#studio-subtitle").textContent = entry?.detail ?? "";
    _renderStudioPropertiesPane(objectName);
    startStudioLoop();
  }

  function closeStudio() {
    if (!_studioState.modalEl) return;
    _studioState.modalEl.style.display = "none";
    _studioState.modalObject = null;
    _studioState.dragHandle = null;
    // Re-render the parent Editor cards so the thumbnail reflects any
    // values the user changed via Studio drag handles or sliders.
    syncTunerPanelToTuning();
  }

  // After tuning values change anywhere (Studio, slider, profile load),
  // walk every tuner-row in the panel and refresh its label so the
  // shown value matches the active config. The thumbnails read live
  // through getTuning() each frame so they don't need explicit
  // refreshing.
  function syncTunerPanelToTuning() {
    const panel = document.getElementById("object-tuner");
    if (!panel) return;
    panel.querySelectorAll(".tuner-row[data-path]").forEach((row) => {
      const path = row.dataset.path;
      const control = TUNING_CONTROL_LOOKUP.get(path);
      if (!control) return;
      const val = clampControlValue(control, getTuning(path, control.min));
      const labelText = formatControlValue(control, val);
      row.querySelectorAll("input").forEach((inp) => {
        inp.value = labelText;
      });
    });
  }

  // Tuning paths that apply globally rather than to one object,
  // organised into thematic groups so the panel reads as three
  // small focused decisions rather than one long flat list. Each
  // group gets a heading + one-line blurb explaining what tuning
  // these knobs together would change.
  const GLOBAL_TUNING_GROUPS = [
    {
      title: "Run rules",
      blurb: "How a run starts, ends, and punishes the player.",
      paths: [
        "rules.summitGoalMeters",
        "rules.maxLives",
        "rules.respawnInvulnSeconds",
        "rules.fallLifeLossDistance",
      ],
    },
    {
      title: "World scale",
      blurb: "Multipliers applied to every spawned object — set the overall difficulty knob without touching individual objects.",
      paths: [
        "global.platformGapScale",
        "global.platformWidthScale",
        "global.objectSizeScale",
        "global.objectSpeedScale",
      ],
    },
    {
      title: "Spawn frequency & shared timing",
      blurb: "Spawn-rate knobs that don't fit on a single object, plus the cooldown shared by every assist pad.",
      paths: [
        "global.spawnRateMultiplier",
        "platforms.sidePlatformChanceMultiplier",
        "assists.triggerCooldown",
      ],
    },
  ];

  function buildControlRowMarkup(control) {
    const current = clampControlValue(control, getTuning(control.path, control.min));
    const value = formatControlValue(control, current);
    const id = controlId(control.path);
    const minLabel = formatControlValue(control, control.min);
    const maxLabel = formatControlValue(control, control.max);
    // Single inline track: [min] [—slider—] [max] [number]. The label
    // sits above; the value lives in the number input on the right
    // (no duplicate readout next to the title — the input is the
    // single source-of-truth display).
    return `
      <div class="tuner-row" data-path="${control.path}">
        <label for="${id}" class="tuner-row-label">${control.label}</label>
        <div class="tuner-row-track">
          <span class="tuner-row-bound">${minLabel}</span>
          <input id="${id}" class="tuner-range" data-path="${control.path}" type="range" min="${control.min}" max="${control.max}" step="${control.step}" value="${value}">
          <span class="tuner-row-bound">${maxLabel}</span>
          <input class="tuner-number" data-path="${control.path}" type="number" min="${control.min}" max="${control.max}" step="${control.step}" value="${value}">
        </div>
        <p>${control.detail}</p>
      </div>
    `;
  }

  function buildObjectEditorMarkup() {
    return OBJECT_LEGEND_SECTIONS.map((section) => {
      const cards = section.entries
        .map((entry) => {
          // Cards are now browse-only — the Edit button is the single
          // affordance for changing values. Inline sliders moved into
          // the Edit modal's Properties pane so the catalogue page
          // stays scannable.
          const hasRenderer = !!STUDIO_RENDERERS[entry.name];
          const editBtnHtml = hasRenderer ? `
            <button type="button" class="object-editor-card__studio"
                    data-studio-open="${escapeHtml(entry.name)}"
                    title="Open this object in the focus editor">🎬 Edit</button>
          ` : `<span class="object-editor-card__studio is-disabled" title="No editor for this entry yet">—</span>`;
          return `
            <article class="object-editor-card${hasRenderer ? " has-renderer" : ""}">
              <header class="object-editor-card__head">
                <span class="object-editor-card__icon">${legendIconMarkup(entry)}</span>
                <div class="object-editor-card__meta">
                  <h4>${escapeHtml(entry.name)}</h4>
                  <p>${entry.detail}</p>
                </div>
                ${editBtnHtml}
              </header>
            </article>
          `;
        })
        .join("");
      return `
        <details class="tuner-group" open>
          <summary>${section.title}</summary>
          <div class="object-editor-grid">${cards}</div>
        </details>
      `;
    }).join("");
  }

  function buildProfilesMarkup() {
    const names = profileNames();
    const isStartup = (name) => defaultProfileName === name;
    const cardsHtml = names.length === 0
      ? `<p class="profiles-empty">No saved profiles yet — type a name below to capture your current tuning.</p>`
      : names.map((name) => `
          <article class="profile-card${isStartup(name) ? " is-default" : ""}">
            <header class="profile-card__head">
              <span class="profile-card__name">
                ${isStartup(name) ? '<span class="profile-card__star" title="Loaded automatically on every page open">⭐</span>' : ""}
                ${escapeHtml(name)}
              </span>
              ${isStartup(name) ? '<span class="profile-card__badge">Startup default</span>' : ""}
            </header>
            <div class="profile-card__actions">
              <button type="button" class="profile-card__primary" data-profile-action="load" data-name="${escapeHtml(name)}">▶ Load</button>
              <button type="button" data-profile-action="${isStartup(name) ? "clear-default" : "set-default"}" data-name="${escapeHtml(name)}">${isStartup(name) ? "Clear default" : "Set as default"}</button>
              <button type="button" data-profile-action="rename" data-name="${escapeHtml(name)}">Rename</button>
              <button type="button" class="profile-card__danger" data-profile-action="delete" data-name="${escapeHtml(name)}">Delete</button>
            </div>
          </article>
        `).join("");

    const statusHtml = tunerStatus
      ? `<p class="profiles-status${tunerStatusLevel === "error" ? " is-error" : ""}">${escapeHtml(tunerStatus)}</p>`
      : "";

    return `
      ${statusHtml}
      <p class="profiles-blurb">Snapshots of your current tuning. Load one to swap presets; star one to load it automatically on every page open.</p>
      <div class="profiles-list">${cardsHtml}</div>
      <div class="profiles-save-row">
        <input id="tuner-profile-name" type="text" maxlength="48"
               placeholder="Name this profile (e.g. Fast Chaos)"
               aria-label="New profile name">
        <button type="button" id="tuner-save-profile" class="profile-save-btn"
                title="Save your current tuning as a new profile">💾 Save current</button>
      </div>
    `;
  }

  function buildGlobalTuningMarkup() {
    return GLOBAL_TUNING_GROUPS.map((group) => {
      const controls = group.paths
        .map((p) => TUNING_CONTROL_LOOKUP.get(p))
        .filter(Boolean);
      if (controls.length === 0) return "";
      return `
        <section class="global-tuning-group">
          <h4 class="global-tuning-group__title">${escapeHtml(group.title)}</h4>
          <p class="global-tuning-group__blurb">${escapeHtml(group.blurb)}</p>
          <div class="tuner-rows">${controls.map(buildControlRowMarkup).join("")}</div>
        </section>
      `;
    }).join("");
  }

  function buildLegendMarkup() {
    return OBJECT_LEGEND_SECTIONS.map((section) => {
      const items = section.entries
        .map(
          (entry) => `
            <li class="legend-item">
              ${legendIconMarkup(entry)}
              <span><strong>${entry.name}</strong>: ${entry.detail}</span>
            </li>
          `
        )
        .join("");
      return `
        <details class="tuner-group" open>
          <summary>${section.title}</summary>
          <ul class="tuner-legend-list">${items}</ul>
        </details>
      `;
    }).join("");
  }

  function buildProfileOptionsMarkup(selected = "") {
    const names = profileNames();
    if (names.length === 0) {
      return '<option value="">No saved profiles</option>';
    }
    return names
      .map((name) => `<option value="${escapeHtml(name)}"${name === selected ? " selected" : ""}>${escapeHtml(name)}</option>`)
      .join("");
  }

  function buildControlsMarkup() {
    return TUNING_CONTROL_SECTIONS.map((section) => {
      const rows = section.controls
        .map((control) => {
          const current = clampControlValue(control, getTuning(control.path, control.min));
          const value = formatControlValue(control, current);
          const id = controlId(control.path);
          return `
            <div class="tuner-row" data-path="${control.path}">
              <div class="tuner-row-top">
                <label for="${id}">${control.label}</label>
                <span>${value}</span>
              </div>
              <div class="tuner-inputs">
                <input id="${id}" class="tuner-range" data-path="${control.path}" type="range" min="${control.min}" max="${control.max}" step="${control.step}" value="${value}">
                <input class="tuner-number" data-path="${control.path}" type="number" min="${control.min}" max="${control.max}" step="${control.step}" value="${value}">
              </div>
              <p>${control.detail}</p>
            </div>
          `;
        })
        .join("");
      return `
        <details class="tuner-group">
          <summary>${section.title}</summary>
          <div class="tuner-rows">${rows}</div>
        </details>
      `;
    }).join("");
  }

  function applyImmediateRuleTweaks(path) {
    if (path === "rules.maxLives") {
      const cap = maxLivesForRun();
      lives = gameState === "running" ? Math.min(lives, cap) : cap;
      updateHud();
    }
  }

  function syncControlInputs(path, value, sourceClass) {
    const control = TUNING_CONTROL_LOOKUP.get(path);
    if (!control) {
      return;
    }
    const textValue = formatControlValue(control, value);
    // The same control path may be rendered in two surfaces — the
    // main Object Editor panel AND the Edit modal's properties pane
    // (when open). Sync both so a drag-handle update on the canvas
    // moves the slider AND the readout in the side panel.
    const scopes = [
      document.getElementById("object-tuner"),
      document.getElementById("object-studio-modal"),
    ].filter(Boolean);

    for (const scope of scopes) {
      scope.querySelectorAll(`[data-path="${path}"]`).forEach((inputEl) => {
        if (sourceClass && inputEl.classList.contains(sourceClass)) {
          return;
        }
        if ("value" in inputEl && inputEl.tagName !== "DIV") {
          inputEl.value = textValue;
        }
      });

      // (No inline-value span to update anymore — the number input on
      // the right is the single readout. Slider value sync above
      // already handled it.)
    }
  }

  function onTunerInput(path, rawValue, sourceClass) {
    const control = TUNING_CONTROL_LOOKUP.get(path);
    if (!control) {
      return;
    }
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed)) {
      return;
    }
    const clampedValue = clampControlValue(control, parsed);
    setTuning(path, clampedValue);
    syncControlInputs(path, clampedValue, sourceClass);
    applyImmediateRuleTweaks(path);
  }

  function renderObjectTuner() {
    const panel = document.getElementById("object-tuner");
    if (!panel) {
      return;
    }

    panel.innerHTML = `
      <div class="tuner-header">
        <div>
          <h2>Object Editor</h2>
          <p>Edit per-object defaults — frequency, size, speed, and behaviour. Saved to your profile, applies across runs.</p>
        </div>
        <div class="tuner-actions">
          <button type="button" id="tuner-reset">Reset</button>
          <button type="button" id="tuner-close">Close</button>
        </div>
      </div>
      <details class="tuner-group">
        <summary>Profiles</summary>
        ${buildProfilesMarkup()}
      </details>
      <details class="tuner-group" open>
        <summary>World &amp; Run Rules</summary>
        <p class="tuner-note">Three tight groups — what the run is, how the whole world scales, how often things appear. Per-object tuning lives below.</p>
        ${buildGlobalTuningMarkup()}
      </details>
      <details class="tuner-group" open>
        <summary>Object Editor</summary>
        <p class="tuner-note">Each card shows the icon, description, and the values that act on it. Click 🎬 Edit to open the focus view with an in-game-scale preview and drag-to-resize.</p>
        ${buildObjectEditorMarkup()}
      </details>
    `;

    // Wire Edit entry buttons (one per object card with a renderer).
    // The animation loop only runs when the modal is open, so cards
    // themselves stay static (just the legend icon).
    panel.querySelectorAll("[data-studio-open]").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        openStudio(btn.dataset.studioOpen);
      });
    });

    panel.querySelectorAll(".tuner-range").forEach((inputEl) => {
      inputEl.addEventListener("input", (event) => {
        const path = event.currentTarget.getAttribute("data-path");
        onTunerInput(path, event.currentTarget.value, "tuner-range");
      });
    });

    panel.querySelectorAll(".tuner-number").forEach((inputEl) => {
      inputEl.addEventListener("change", (event) => {
        const path = event.currentTarget.getAttribute("data-path");
        onTunerInput(path, event.currentTarget.value, "tuner-number");
      });
    });

    panel.querySelector("#tuner-reset")?.addEventListener("click", () => {
      resetTuning();
      renderObjectTuner();
      applyImmediateRuleTweaks("rules.maxLives");
    });

    // Save-current-as-new-profile
    panel.querySelector("#tuner-save-profile")?.addEventListener("click", () => {
      const input = panel.querySelector("#tuner-profile-name");
      const name = (input?.value ?? "").trim();
      if (!name) {
        setTunerStatus("Type a name for this profile first.", "error");
        renderObjectTuner();
        return;
      }
      if (tuningProfiles[name]) {
        if (!confirm(`A profile called "${name}" already exists. Overwrite it with current tuning?`)) {
          return;
        }
      }
      if (saveCurrentAsProfile(name) && input) {
        input.value = "";
      }
      renderObjectTuner();
    });
    // Enter-to-save in the name input
    panel.querySelector("#tuner-profile-name")?.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        panel.querySelector("#tuner-save-profile")?.click();
      }
    });

    // Per-card actions — Load / Set default / Rename / Delete.
    // Single delegated handler keyed on data-profile-action so new
    // actions can be added without rewiring.
    panel.querySelectorAll("[data-profile-action]").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const action = btn.dataset.profileAction;
        const name = btn.dataset.name;
        if (!action || !name) return;
        if (action === "load") {
          if (loadProfile(name)) applyImmediateRuleTweaks("rules.maxLives");
        } else if (action === "set-default") {
          setDefaultProfile(name);
        } else if (action === "clear-default") {
          setDefaultProfile(null);
        } else if (action === "rename") {
          const next = window.prompt(`Rename "${name}" to:`, name);
          if (next != null) renameProfile(name, next);
        } else if (action === "delete") {
          if (confirm(`Delete profile "${name}"? This cannot be undone.`)) {
            deleteProfile(name);
          }
        }
        renderObjectTuner();
      });
    });

    panel.querySelector("#tuner-close")?.addEventListener("click", () => {
      panel.classList.add("hidden");
      stopStudioLoop();
      closeStudio();
    });
  }

  function ensureObjectTuner() {
    if (document.getElementById("object-tuner")) {
      return;
    }

    const style = document.createElement("style");
    style.textContent = `
      #object-tuner-toggle { position: fixed; left: 0.75rem; bottom: 0.75rem; z-index: 9; border: 1px solid rgba(255,255,255,0.28); background: rgba(8, 24, 41, 0.86); color: #f4f8fd; border-radius: 999px; padding: 0.45rem 0.8rem; cursor: pointer; font: 600 12px/1.2 "Trebuchet MS", sans-serif; }
      #object-tuner { position: fixed; left: 0.75rem; top: 0.75rem; width: min(30rem, 48vw); max-height: calc(100vh - 1.5rem); overflow: auto; z-index: 9; background: rgba(8, 23, 39, 0.88); border: 1px solid rgba(255,255,255,0.16); border-radius: 0.9rem; padding: 0.7rem; color: #f0f6ff; font: 13px/1.35 "Trebuchet MS", sans-serif; backdrop-filter: blur(5px); }
      #object-tuner.hidden { display: none; }
      #object-tuner .tuner-header { display: flex; justify-content: space-between; gap: 0.6rem; align-items: flex-start; margin-bottom: 0.45rem; }
      #object-tuner .tuner-header h2 { margin: 0 0 0.15rem; font-size: 0.98rem; letter-spacing: 0.03em; text-transform: uppercase; }
      #object-tuner .tuner-header p { margin: 0; opacity: 0.78; font-size: 0.78rem; }
      #object-tuner .tuner-actions { display: flex; gap: 0.35rem; }
      #object-tuner button { border: 1px solid rgba(255,255,255,0.24); background: rgba(255,255,255,0.09); color: #f3f8fd; border-radius: 0.45rem; padding: 0.27rem 0.52rem; cursor: pointer; font: 600 11px/1.2 "Trebuchet MS", sans-serif; }
      #object-tuner details { margin: 0.45rem 0; border: 1px solid rgba(255,255,255,0.14); border-radius: 0.6rem; background: rgba(255,255,255,0.03); padding: 0.35rem 0.45rem; }
      #object-tuner summary { cursor: pointer; font-weight: 700; letter-spacing: 0.02em; }
      #object-tuner .tuner-legend-list { margin: 0.35rem 0 0.15rem; padding-left: 0; list-style: none; }
      #object-tuner .legend-item { display: grid; grid-template-columns: 3rem 1fr; gap: 0.45rem; align-items: center; margin: 0.3rem 0; }
      #object-tuner .legend-icon { display: inline-flex; width: 2.85rem; height: 1.6rem; align-items: center; justify-content: center; border: 1px solid rgba(255,255,255,0.2); border-radius: 0.4rem; background: rgba(0,0,0,0.22); }
      #object-tuner .legend-icon svg { width: 2.5rem; height: 1.25rem; }
      #object-tuner .tuner-profile-row { display: flex; gap: 0.35rem; align-items: center; margin: 0.35rem 0; }
      #object-tuner .tuner-profile-row.wrap { flex-wrap: wrap; }
      #object-tuner #tuner-profile-name, #object-tuner #tuner-profile-select { flex: 1; min-width: 9rem; border: 1px solid rgba(255,255,255,0.25); border-radius: 0.34rem; padding: 0.2rem 0.3rem; background: rgba(0,0,0,0.22); color: #eef5ff; }
      #object-tuner .tuner-status { margin: 0.35rem 0 0; font-size: 0.74rem; opacity: 0.88; }
      #object-tuner .tuner-status.error { color: #ffd3cf; }
      #object-tuner .tuner-status-meta { margin: 0.2rem 0 0; font-size: 0.72rem; opacity: 0.75; }
      #object-tuner .tuner-controls { margin-top: 0.3rem; }
      #object-tuner .global-tuning-group { margin: 0.55rem 0 0.7rem; padding: 0.5rem 0.55rem 0.55rem; border: 1px solid rgba(255,255,255,0.08); border-radius: 0.55rem; background: rgba(255,255,255,0.025); }
      #object-tuner .global-tuning-group:first-child { margin-top: 0; }
      #object-tuner .global-tuning-group__title { margin: 0 0 0.18rem; font-size: 0.86rem; letter-spacing: 0.02em; color: #ffe4a8; }
      #object-tuner .global-tuning-group__blurb { margin: 0 0 0.5rem; font-size: 0.74rem; opacity: 0.7; }
      /* --- Profiles section --- */
      #object-tuner .profiles-blurb { margin: 0 0 0.55rem; font-size: 0.78rem; opacity: 0.78; }
      #object-tuner .profiles-empty { margin: 0.4rem 0 0.5rem; padding: 0.55rem 0.7rem; font-size: 0.78rem; opacity: 0.7; font-style: italic; border: 1px dashed rgba(255,255,255,0.18); border-radius: 0.45rem; background: rgba(255,255,255,0.03); }
      #object-tuner .profiles-list { display: grid; grid-template-columns: 1fr; gap: 0.45rem; margin-bottom: 0.6rem; }
      #object-tuner .profile-card { border: 1px solid rgba(255,255,255,0.12); border-radius: 0.55rem; background: rgba(0,0,0,0.18); padding: 0.5rem 0.6rem; }
      #object-tuner .profile-card.is-default { border-color: rgba(255, 222, 145, 0.55); background: rgba(255, 222, 145, 0.06); }
      #object-tuner .profile-card__head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; margin-bottom: 0.4rem; }
      #object-tuner .profile-card__name { font-weight: 600; font-size: 0.92rem; }
      #object-tuner .profile-card__star { margin-right: 0.18rem; }
      #object-tuner .profile-card__badge { font: 600 10px/1 "Trebuchet MS", sans-serif; letter-spacing: 0.05em; text-transform: uppercase; padding: 0.18rem 0.45rem; border-radius: 999px; background: rgba(255, 222, 145, 0.18); color: #ffe8b3; }
      #object-tuner .profile-card__actions { display: flex; gap: 0.32rem; flex-wrap: wrap; }
      #object-tuner .profile-card__actions button { font-size: 0.74rem; padding: 0.24rem 0.55rem; }
      #object-tuner .profile-card__primary { background: rgba(255, 222, 145, 0.22) !important; border-color: rgba(255, 222, 145, 0.55) !important; color: #ffe8b3 !important; }
      #object-tuner .profile-card__danger:hover { background: rgba(176, 74, 44, 0.32) !important; border-color: rgba(255, 110, 70, 0.5) !important; color: #ffd0c2 !important; }
      #object-tuner .profiles-save-row { display: grid; grid-template-columns: 1fr auto; gap: 0.45rem; margin-bottom: 0.55rem; }
      #object-tuner #tuner-profile-name { border: 1px solid rgba(255,255,255,0.25); border-radius: 0.4rem; padding: 0.32rem 0.5rem; background: rgba(0,0,0,0.22); color: #eef5ff; font: 13px/1.2 "Trebuchet MS", sans-serif; }
      #object-tuner #tuner-profile-name:focus { outline: none; border-color: rgba(255, 222, 145, 0.5); }
      #object-tuner .profile-save-btn { background: rgba(148, 224, 168, 0.18) !important; border-color: rgba(148, 224, 168, 0.5) !important; color: #b8f3c8 !important; padding: 0.32rem 0.85rem !important; }
      #object-tuner .profiles-status { margin: 0 0 0.55rem; padding: 0.4rem 0.6rem; font-size: 0.78rem; border-radius: 0.4rem; background: rgba(148, 224, 168, 0.12); border: 1px solid rgba(148, 224, 168, 0.3); color: #cef0d6; }
      #object-tuner .profiles-status.is-error { background: rgba(220, 80, 60, 0.14); border-color: rgba(255, 110, 70, 0.45); color: #ffd0c2; }
      #object-tuner .tuner-note { margin: 0.2rem 0 0.45rem; opacity: 0.8; font-size: 0.76rem; }
      #object-tuner .tuner-rows { display: grid; grid-template-columns: 1fr; gap: 0.45rem; margin-top: 0.3rem; }
      #object-tuner .tuner-row, #object-studio-modal .tuner-row { border: 1px solid rgba(255,255,255,0.1); border-radius: 0.5rem; padding: 0.38rem 0.55rem 0.42rem; background: rgba(0,0,0,0.12); }
      #object-tuner .tuner-row-label, #object-studio-modal .tuner-row-label { display: block; font-weight: 600; font-size: 0.82rem; margin-bottom: 0.25rem; }
      #object-tuner .tuner-row-track, #object-studio-modal .tuner-row-track { display: grid; grid-template-columns: auto 1fr auto 4.4rem; gap: 0.55rem; align-items: center; }
      #object-tuner .tuner-row-bound, #object-studio-modal .tuner-row-bound { font: 600 11px/1 "Consolas", monospace; opacity: 0.55; min-width: 1.6rem; text-align: center; }
      #object-tuner input[type="range"], #object-studio-modal input[type="range"] { width: 100%; accent-color: #ffe19a; }
      #object-tuner input[type="number"], #object-studio-modal input[type="number"] { width: 100%; border: 1px solid rgba(255,255,255,0.25); border-radius: 0.34rem; padding: 0.18rem 0.3rem; background: rgba(0,0,0,0.22); color: #eef5ff; font: 600 12px/1.1 "Consolas", monospace; text-align: right; }
      #object-tuner .tuner-row p, #object-studio-modal .tuner-row p { margin: 0.32rem 0 0; font-size: 0.72rem; opacity: 0.72; }
      #object-tuner .object-editor-grid { display: grid; grid-template-columns: 1fr; gap: 0.5rem; margin-top: 0.4rem; }
      #object-tuner .object-editor-card { border: 1px solid rgba(255,255,255,0.16); border-radius: 0.55rem; background: rgba(0,0,0,0.18); padding: 0.5rem 0.55rem; }
      #object-tuner .object-editor-card__head { display: grid; grid-template-columns: 3.4rem 1fr auto; gap: 0.55rem; align-items: center; margin-bottom: 0.4rem; }
      #object-tuner .object-editor-card__icon { display: inline-flex; width: 3.1rem; height: 1.7rem; align-items: center; justify-content: center; border: 1px solid rgba(255,255,255,0.22); border-radius: 0.4rem; background: rgba(0,0,0,0.28); }
      #object-tuner .object-editor-card__studio { font: inherit; font-size: 0.74rem; font-weight: 600; padding: 0.22rem 0.55rem; border-radius: 999px; border: 1px solid rgba(255, 222, 145, 0.55); background: rgba(255, 222, 145, 0.18); color: rgba(255, 234, 178, 1); cursor: pointer; }
      #object-tuner .object-editor-card__studio:hover { background: rgba(255, 222, 145, 0.32); }
      #object-tuner .object-editor-card__studio.is-disabled { border-color: rgba(255,255,255,0.16); background: transparent; color: rgba(255,255,255,0.4); cursor: default; }
      #object-tuner .object-editor-card__thumb { display: block; width: 100%; height: auto; aspect-ratio: 320 / 160; margin-bottom: 0.45rem; border: 1px solid rgba(255,255,255,0.12); border-radius: 0.4rem; background: #0d1828; }
      #object-tuner .object-editor-card__icon svg { width: 2.7rem; height: 1.35rem; }
      #object-tuner .object-editor-card__meta h4 { margin: 0; font-size: 0.84rem; letter-spacing: 0.02em; }
      #object-tuner .object-editor-card__meta p { margin: 0.12rem 0 0; opacity: 0.78; font-size: 0.72rem; }
      #object-tuner .object-editor-card__controls { display: grid; grid-template-columns: 1fr; gap: 0.4rem; }
      #object-tuner .object-editor-empty { margin: 0; opacity: 0.6; font-size: 0.72rem; font-style: italic; }
      @media (max-width: 980px) {
        #object-tuner { width: calc(100vw - 1.5rem); max-height: 68vh; }
        #object-tuner .legend-item { grid-template-columns: 2.6rem 1fr; }
      }
    `;
    document.head.appendChild(style);

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.id = "object-tuner-toggle";
    toggle.textContent = "Developer Tools (Esc)";
    document.body.appendChild(toggle);

    const panel = document.createElement("aside");
    panel.id = "object-tuner";
    panel.classList.add("hidden");
    document.body.appendChild(panel);

    toggle.addEventListener("click", () => {
      toggleObjectTuner({ allowEnableDeveloperMode: false });
    });

    renderObjectTuner();
    applyImmediateRuleTweaks("rules.maxLives");
  }

  function addPlatform({
    x,
    y,
    width,
    type = "static",
    surface = "normal",
    moveAmp = 0,
    moveSpeed = 0,
    phase = rand() * Math.PI * 2,
    blinkCycle = 2.5,
    blinkVisibleDuration = 1.5,
    blinkPhase = rand() * 10,
  }) {
    const platform = {
      id: nextPlatformId++,
      x,
      y,
      width,
      height: 14,
      type,
      surface,
      originX: x,
      originY: y,
      baseX: x,
      moveAmp,
      moveSpeed,
      phase,
      t: rand() * 5,
      dx: 0,
      touched: false,
      crumbleTimer: 0,
      respawnTimer: 0,
      falling: false,
      vy: 0,
      blinkCycle,
      blinkVisibleDuration,
      blinkPhase,
    };
    platforms.push(platform);
    return platform;
  }

  function addHazard(definition) {
    const hazard = {
      id: nextHazardId++,
      ...definition,
    };
    if (typeof hazard.originY !== "number") {
      hazard.originY = hazard.y ?? 0;
    }
    hazards.push(hazard);
    return hazard;
  }

  function addAssist(definition) {
    const assist = {
      id: nextAssistId++,
      cooldown: 0,
      pulse: rand() * 10,
      ...definition,
    };
    assists.push(assist);
    return assist;
  }

  function addZone(definition) {
    const zone = {
      id: nextZoneId++,
      phase: rand() * 10,
      ...definition,
    };
    zones.push(zone);
    return zone;
  }

  function addStickyWall(definition) {
    const wall = {
      id: nextWallId++,
      ...definition,
    };
    stickyWalls.push(wall);
    return wall;
  }

  function addZipline(definition) {
    const dx = definition.x2 - definition.x1;
    const dy = definition.y2 - definition.y1;
    const zipline = {
      id: nextZiplineId++,
      ...definition,
      length: Math.hypot(dx, dy),
    };
    ziplines.push(zipline);
    return zipline;
  }

  function addEnemy(definition) {
    const enemy = {
      id: nextEnemyId++,
      ...definition,
    };
    if (typeof enemy.originY !== "number") {
      enemy.originY = enemy.y ?? 0;
    }
    enemies.push(enemy);
    return enemy;
  }

  function addProjectile(definition) {
    const projectile = {
      id: nextProjectileId++,
      ...definition,
    };
    projectiles.push(projectile);
    return projectile;
  }

  function getPlatformById(id) {
    if (id === null) {
      return null;
    }
    return platforms.find((platform) => platform.id === id) ?? null;
  }

  function getZiplineById(id) {
    if (id === null) {
      return null;
    }
    return ziplines.find((zipline) => zipline.id === id) ?? null;
  }

  function blinkInfo(platform) {
    if (platform.type !== "blink") {
      return {
        visible: true,
        alpha: 1,
        warning: false,
      };
    }

    const cycle = platform.blinkCycle;
    const visibleDuration = platform.blinkVisibleDuration;
    const t = (worldTime + platform.blinkPhase) % cycle;
    const visible = t < visibleDuration;
    const timeToToggle = visible ? visibleDuration - t : cycle - t;
    const warning = timeToToggle < 0.3;

    let alpha = 1;
    if (visible) {
      alpha = warning ? 0.55 + 0.45 * (timeToToggle / 0.3) : 1;
    } else {
      alpha = warning ? 0.07 + 0.25 * (1 - timeToToggle / 0.3) : 0.03;
    }

    return {
      visible,
      alpha,
      warning,
    };
  }

  function platformIsCollidable(platform) {
    if (platform.falling) {
      return false;
    }
    if (platform.type === "blink") {
      return blinkInfo(platform).visible;
    }
    return true;
  }

  function setCheckpoint(platform) {
    if (!platform || platform.falling) {
      return;
    }
    if (platform.type === "crumbly" || platform.type === "blink") {
      return;
    }
    checkpoint.platformId = platform.id;
    checkpoint.offsetX = clamp(player.x - platform.x, -platform.width * 0.33, platform.width * 0.33);
    checkpoint.x = player.x;
    checkpoint.y = platform.y - player.h * 0.5;
    checkpointPulse = 1;
  }

  function checkpointPosition() {
    if (checkpoint.platformId !== null) {
      const platform = getPlatformById(checkpoint.platformId);
      if (platform && !platform.falling) {
        const minX = platform.x - platform.width * 0.5 + player.w * 0.52;
        const maxX = platform.x + platform.width * 0.5 - player.w * 0.52;
        const fallbackX = platform.x;
        const spawnX = minX <= maxX ? clamp(platform.x + checkpoint.offsetX, minX, maxX) : fallbackX;
        return {
          x: spawnX,
          y: platform.y - player.h * 0.5,
        };
      }
    }
    return {
      x: checkpoint.x,
      y: checkpoint.y,
    };
  }

  function resetPlayerAbilities() {
    player.dashCharges = 1;
    player.doubleJumpUsed = false;
    player.groundPound = false;
    player.wallSlide = false;
    player.wallDir = 0;
  }

  function resetPlayerToCheckpoint(invulnerable) {
    const spawn = checkpointPosition();
    player.x = spawn.x;
    player.y = spawn.y;
    player.vx = 0;
    player.vy = 0;
    player.onGround = false;
    player.groundPlatformId = null;
    player.coyote = 0;
    player.jumpBuffer = 0;
    player.landSquash = 0;
    player.dropThroughTimer = 0;
    player.dashTimer = 0;
    player.dashCooldown = 0;
    player.ziplineId = null;
    player.ledgeGrab.active = false;
    resetPlayerAbilities();

    if (invulnerable) {
      player.invuln = getTuning("rules.respawnInvulnSeconds", RESPAWN_INVULN_SECONDS);
    }
    cameraY = lerp(cameraY, player.y - viewportHeight * 0.62, 0.72);
  }

  function resetWorld() {
    stopCelebration();
    clearSummitBanner();

    platforms = [];
    hazards = [];
    assists = [];
    zones = [];
    stickyWalls = [];
    ziplines = [];
    enemies = [];
    projectiles = [];

    nextPlatformId = 1;
    nextAssistId = 1;
    nextZoneId = 1;
    nextWallId = 1;
    nextZiplineId = 1;
    nextEnemyId = 1;
    nextProjectileId = 1;
    nextHazardId = 1;
    worldFromSnapshot = false;

    const centerX = viewportWidth * 0.5;
    const margin = 16;
    const maxPlatformWidth = Math.max(96, viewportWidth - margin * 2);
    const baseWidth = Math.min(290, maxPlatformWidth);
    const leftWidth = Math.min(164, maxPlatformWidth * 0.62);
    const rightWidth = Math.min(148, maxPlatformWidth * 0.56);

    const leftX = clamp(centerX - Math.min(165, viewportWidth * 0.34), margin + leftWidth * 0.5, viewportWidth - margin - leftWidth * 0.5);
    const rightX = clamp(centerX + Math.min(172, viewportWidth * 0.35), margin + rightWidth * 0.5, viewportWidth - margin - rightWidth * 0.5);

    const p1 = addPlatform({
      x: centerX,
      y: 134,
      width: baseWidth,
      type: "static",
      surface: "normal",
    });
    const p2 = addPlatform({
      x: leftX,
      y: 24,
      width: leftWidth,
      type: "static",
      surface: "normal",
    });
    const p3 = addPlatform({
      x: rightX,
      y: -92,
      width: rightWidth,
      type: "static",
      surface: "normal",
    });

    highestGeneratedY = p3.y;
    lastSpawnX = rightX;
    lastBranchSpawnX = leftX;
    rowsSinceBranchPath = 0;
    routeChallengeHeat = 0;
    countdownLockY = p2.y + player.h * 0.5 + 6;
    startLineY = p3.y - 34;

    player.x = centerX;
    player.y = p1.y - player.h * 0.5;
    player.vx = 0;
    player.vy = 0;
    player.onGround = true;
    player.groundPlatformId = p1.id;
    player.coyote = COYOTE_TIME;
    player.jumpBuffer = 0;
    player.invuln = 0;
    player.facing = 1;
    player.landSquash = 0;
    player.dropThroughTimer = 0;
    player.dashTimer = 0;
    player.dashCooldown = 0;
    player.ziplineId = null;
    player.ledgeGrab.active = false;
    resetPlayerAbilities();

    checkpoint.x = player.x;
    checkpoint.y = player.y;
    checkpoint.platformId = p1.id;
    checkpoint.offsetX = 0;
    checkpointPulse = 0;

    cameraY = player.y - viewportHeight * 0.62;
    cameraShake = 0;

    elapsedTime = 0;
    lives = maxLivesForRun();
    currentHeight = 0;
    peakHeight = 0;
    runDeaths = 0;
    activeRunBlemished = false;
    activeRunBlemishReason = "";
    runElapsed = 0;
    worldTime = 0;
    countdownElapsed = 0;
    raceTimerStarted = false;
    hitstopTimer = 0;

    // Pin spawn coords now so F8 captures the *starting* position, not the
    // current player position (which may be at the finish line by F8 time).
    worldSpawn = {
      playerX: player.x,
      playerY: player.y,
      startLineY,
      countdownLockY,
      checkpointPlatformId: checkpoint.platformId,
    };

    generateFullLevel();
    updateHud();
  }

  // ──────────────────────────────────────────────────────────────────────
  // Level snapshot serialization
  // ──────────────────────────────────────────────────────────────────────
  // The "snapshot" is a pure-JSON representation of the entire level. It's
  // produced once (eventually by an admin tool, today by the dev round-trip
  // button) and consumed by every client that races the same daily seed —
  // making the world byte-for-byte identical regardless of client locale,
  // window size, climb speed, or PRNG implementation drift.

  const SNAPSHOT_VERSION = 1;

  function platformToSnapshot(p) {
    const out = { id: p.id, x: p.x, y: p.y, width: p.width, type: p.type, surface: p.surface };
    if (p.type === "moving") {
      out.moveAmp = p.moveAmp;
      out.moveSpeed = p.moveSpeed;
      out.phase = p.phase;
      out.t = p.t;
    } else if (p.type === "blink") {
      out.blinkCycle = p.blinkCycle;
      out.blinkVisibleDuration = p.blinkVisibleDuration;
      out.blinkPhase = p.blinkPhase;
    }
    return out;
  }

  function hazardToSnapshot(h) {
    const base = { id: h.id, kind: h.kind };
    switch (h.kind) {
      case "saw":
        return { ...base, x: h.x, y: h.y, baseX: h.baseX, moveAmp: h.moveAmp, moveSpeed: h.moveSpeed, radius: h.radius, t: h.t };
      case "laser":
        return {
          ...base,
          x1: h.x1, x2: h.x2, y: h.y,
          warnDuration: h.warnDuration, activeDuration: h.activeDuration, cooldownDuration: h.cooldownDuration,
          thickness: h.thickness, t: h.t,
        };
      case "oscSpike":
        return { ...base, x: h.x, y: h.y, baseY: h.baseY, amp: h.amp, speed: h.speed, width: h.width, height: h.height, t: h.t };
      case "firebar":
        return { ...base, x: h.x, y: h.y, length: h.length, thickness: h.thickness, rotSpeed: h.rotSpeed, angle: h.angle };
      default:
        return { ...base, ...h };
    }
  }

  function assistToSnapshot(a) {
    const out = { id: a.id, type: a.type, x: a.x, y: a.y, width: a.width, platformId: a.platformId, offsetX: a.offsetX, offsetY: a.offsetY };
    if (a.direction !== undefined) out.direction = a.direction;
    return out;
  }

  function zoneToSnapshot(z) {
    const out = { id: z.id, type: z.type, x: z.x, y: z.y, width: z.width, height: z.height, phase: z.phase };
    if (z.originY !== undefined) out.originY = z.originY;
    if (z.type === "wind") {
      out.fx = z.fx;
      out.fy = z.fy;
    } else if (z.type === "lowgrav") {
      out.gravityScale = z.gravityScale;
    }
    return out;
  }

  function stickyWallToSnapshot(w) {
    return { id: w.id, x: w.x, y: w.y, width: w.width, height: w.height, originY: w.originY };
  }

  function ziplineToSnapshot(z) {
    return { id: z.id, x1: z.x1, y1: z.y1, x2: z.x2, y2: z.y2, speed: z.speed, originY: z.originY };
  }

  function enemyToSnapshot(e) {
    const base = { id: e.id, kind: e.kind, x: e.x, y: e.y, radius: e.radius, originY: e.originY };
    switch (e.kind) {
      case "patroller":
        return { ...base, platformId: e.platformId, dir: e.dir, speed: e.speed };
      case "jumper":
        return { ...base, platformId: e.platformId, vx: e.vx, jumpTimer: e.jumpTimer, jumpInterval: e.jumpInterval, jumpScale: e.jumpScale };
      case "shooter":
        return { ...base, platformId: e.platformId, cooldown: e.cooldown, interval: e.interval, chargeTime: e.chargeTime };
      case "chaser":
        return { ...base, vx: e.vx, vy: e.vy };
      default:
        return { ...base, ...e };
    }
  }

  function serializeWorld() {
    // Always use the pinned spawn (set at world-creation time). Reading
    // player.x/player.y here would bake the player's *current* coords into
    // the snapshot — pressing F8 mid-run would teleport future players to
    // wherever the dev was standing.
    const spawn = worldSpawn || {
      playerX: player.x,
      playerY: player.y,
      startLineY,
      countdownLockY,
      checkpointPlatformId: checkpoint.platformId,
    };
    return {
      version: SNAPSHOT_VERSION,
      worldWidth: WORLD_WIDTH,
      summitGoalMeters: getTuning("rules.summitGoalMeters", DEFAULT_SUMMIT_GOAL_METERS),
      spawn,
      platforms: platforms.map(platformToSnapshot),
      hazards: hazards.map(hazardToSnapshot),
      assists: assists.map(assistToSnapshot),
      zones: zones.map(zoneToSnapshot),
      stickyWalls: stickyWalls.map(stickyWallToSnapshot),
      ziplines: ziplines.map(ziplineToSnapshot),
      enemies: enemies.map(enemyToSnapshot),
    };
  }

  function loadWorldFromSnapshot(snapshot) {
    if (!snapshot || snapshot.version !== SNAPSHOT_VERSION) {
      throw new Error(`Unsupported snapshot version: ${snapshot?.version}`);
    }
    stopCelebration();
    clearSummitBanner();

    platforms = [];
    hazards = [];
    assists = [];
    zones = [];
    stickyWalls = [];
    ziplines = [];
    enemies = [];
    projectiles = [];

    nextPlatformId = 1;
    nextAssistId = 1;
    nextZoneId = 1;
    nextWallId = 1;
    nextZiplineId = 1;
    nextEnemyId = 1;
    nextProjectileId = 1;
    nextHazardId = 1;
    worldFromSnapshot = true;

    // Replay each entity in array order so monotonic ID counters re-derive
    // exactly the same IDs as the original generation pass.
    for (const p of snapshot.platforms) {
      addPlatform({
        x: p.x, y: p.y, width: p.width,
        type: p.type, surface: p.surface,
        moveAmp: p.moveAmp ?? 0,
        moveSpeed: p.moveSpeed ?? 0,
        phase: p.phase ?? 0,
        blinkCycle: p.blinkCycle ?? 2.5,
        blinkVisibleDuration: p.blinkVisibleDuration ?? 1.5,
        blinkPhase: p.blinkPhase ?? 0,
      });
      // addPlatform sets `t = rand() * 5`; replace with snapshot value so
      // moving-platform starting position is deterministic across clients.
      const justAdded = platforms[platforms.length - 1];
      if (p.t !== undefined) justAdded.t = p.t;
    }
    for (const h of snapshot.hazards) addHazard({ ...h });
    for (const a of snapshot.assists) addAssist({ ...a });
    for (const z of snapshot.zones) addZone({ ...z });
    for (const w of snapshot.stickyWalls) addStickyWall({ ...w });
    for (const z of snapshot.ziplines) addZipline({ ...z });
    for (const e of snapshot.enemies) addEnemy({ ...e });

    const spawn = snapshot.spawn;
    startLineY = spawn.startLineY;
    countdownLockY = spawn.countdownLockY;
    highestGeneratedY = snapshot.platforms.reduce((min, p) => Math.min(min, p.y), 0);
    lastSpawnX = 0;
    lastBranchSpawnX = null;
    rowsSinceBranchPath = 0;
    routeChallengeHeat = 0;

    player.x = spawn.playerX;
    player.y = spawn.playerY;
    player.vx = 0;
    player.vy = 0;
    player.onGround = true;
    player.groundPlatformId = spawn.checkpointPlatformId;
    player.coyote = COYOTE_TIME;
    player.jumpBuffer = 0;
    player.invuln = 0;
    player.facing = 1;
    player.landSquash = 0;
    player.dropThroughTimer = 0;
    player.dashTimer = 0;
    player.dashCooldown = 0;
    player.ziplineId = null;
    player.ledgeGrab.active = false;
    resetPlayerAbilities();

    checkpoint.x = player.x;
    checkpoint.y = player.y;
    checkpoint.platformId = spawn.checkpointPlatformId;
    checkpoint.offsetX = 0;
    checkpointPulse = 0;

    cameraY = player.y - viewportHeight * 0.62;
    cameraShake = 0;

    elapsedTime = 0;
    lives = maxLivesForRun();
    currentHeight = 0;
    peakHeight = 0;
    runDeaths = 0;
    activeRunBlemished = false;
    activeRunBlemishReason = "";
    runElapsed = 0;
    worldTime = 0;
    countdownElapsed = 0;
    raceTimerStarted = false;
    hitstopTimer = 0;

    // Mirror the spawn coords we just hydrated from so a re-serialize would
    // round-trip identically.
    worldSpawn = { ...spawn };

    updateHud();
  }

  function abandonActiveRun(reason) {
    if (!activeRunSession || !ecosystem?.abandonRunSession) {
      return;
    }
    ecosystem.abandonRunSession(activeRunSession.runId, reason);
    activeRunSession = null;
  }

  async function startRun() {
    if (runStartInProgress || gameState === "countdown" || gameState === "running") {
      return;
    }

    runStartInProgress = true;
    overlayButtonEl.disabled = true;
    let dailyAttemptDayToRefund = null;

    try {
      const selectedMode = ecosystem?.getSelectedModeCode?.() ?? "ranked";
      let access = evaluateRunAccess(selectedMode);
      if (!access.allowed && selectedMode === "daily") {
        // Local quota counter says the player is out of attempts. Before
        // showing the lockout, double-check with the server in case an
        // admin just reset today's runs (which clears server-side
        // attempt_quotas but can't reach into the player's localStorage).
        // If the server says they have attempts left, reconcile the
        // local counter and re-evaluate.
        try {
          const serverQuota = await ecosystem?.getMyQuota?.();
          if (
            serverQuota &&
            typeof serverQuota.used_count === "number" &&
            serverQuota.used_count < serverQuota.cap
          ) {
            const today = todayKeyUtc();
            if (serverQuota.used_count <= 0) {
              delete playerProfile.dailyAttempts[today];
            } else {
              playerProfile.dailyAttempts[today] = serverQuota.used_count;
            }
            savePlayerProfile();
            access = evaluateRunAccess(selectedMode);
          }
        } catch {
          // Network failed — keep the local lockout, server will reject
          // again at /run/start if the local count was right.
        }
      }
      if (!access.allowed) {
        gameState = "ready";
        showOverlay("Run Locked", access.message, "OK");
        refreshLobbyUi();
        return;
      }

      // Dev-mode → BLEMISHED gate. Every run started while
      // playerProfile.developerMode=true gets RUN_STATUS_BLEMISHED_DEV
      // on submit (see RunValidator.classify) and is excluded from the
      // leaderboard. This was a silent surprise — players would race,
      // see the post-run screen, and notice nothing on the board. Warn
      // up-front so the choice is explicit.
      if (
        selectedMode === "ranked" &&
        playerProfile.developerMode === true &&
        !window.confirm(
          "🧪 Developer mode is ON.\n\n" +
          "This run will be marked BLEMISHED and won't appear on the leaderboard. " +
          "Achievements, daily-best, and placement still don't count.\n\n" +
          "Continue with the run anyway?\n\n" +
          "(Disable Dev mode in Customize popover for a ranked attempt.)"
        )
      ) {
        // Player cancelled — release the lock and let them disable dev
        // mode before trying again.
        gameState = "ready";
        runStartInProgress = false;
        overlayButtonEl.disabled = false;
        refreshLobbyUi();
        return;
      }

      activeRunBlemished = access.blemished;
      activeRunBlemishReason = access.blemishReason;
      // Always reset reroll offset on a fresh Start Run press: F7 cycles
      // are an in-session admin tool, not a persistent override. Without
      // this reset a forgotten reroll could leak salt into a non-dev run.
      _devRerollOffset = 0;

      try {
        abandonActiveRun("restart");
        if (ecosystem?.startRunSession) {
          activeRunSession =
            ecosystem.startRunSession({
              modeCode: selectedMode,
              isDevMode: !!playerProfile.developerMode,
            }) ?? null;
        }
      } catch (error) {
        console.error("Ecosystem start session failed:", error);
        activeRunSession = null;
      }

      // Wait for /run/start to land so we can apply the server-delivered,
      // admin-locked level snapshot before generating the world. Offline
      // play resolves to null and falls back to the legacy generation path.
      let startResult = null;
      if (ecosystem?.awaitRunStart) {
        try {
          startResult = await ecosystem.awaitRunStart();
        } catch (error) {
          console.warn("awaitRunStart threw:", error);
        }
      }

      // Seed the level PRNG *after* the API call has landed: the API call
      // refreshes the daily seed cache from /challenge/today, so doing this
      // first risked using a stale/null cache (especially on the first run
      // after a fresh page load where _fetchAndCacheDailySeed hadn't
      // finished yet). Quota exhaustion (429) is an expected branch — the
      // level still seeds from the daily seed, only submission is skipped.
      configureRunRandom(selectedMode);

      if (startResult && startResult.dailyNotPublished) {
        activeRunSession = null;
        gameState = "ready";
        hideCountdown();
        showOverlay(
          "Daily Not Published",
          startResult.message ||
            "Today's daily isn't published yet. Check back once an admin locks the level.",
          "OK",
          { showLobby: true }
        );
        refreshLobbyUi();
        return;
      }

      if (startResult && startResult.devModeRejected) {
        // Server refused to issue a dev-flagged session token because the
        // signed-in account doesn't carry ADMIN. Force dev mode off so
        // the next attempt issues a normal run, then surface the reason.
        playerProfile.developerMode = false;
        savePlayerProfile();
        if (developerModeEl) developerModeEl.checked = false;
        _dispatchDevModeChanged();
        activeRunSession = null;
        gameState = "ready";
        hideCountdown();
        showOverlay(
          "Developer Mode Restricted",
          startResult.message ||
            "Developer mode runs are admin-only. Disabled for now — try Start Run again.",
          "OK",
          { showLobby: true }
        );
        refreshLobbyUi();
        return;
      }

      clearInput();
      try {
        if (startResult && startResult.levelSnapshot) {
          loadWorldFromSnapshot(startResult.levelSnapshot);
        } else {
          resetWorld();
        }
      } catch (error) {
        console.error("World reset failed; restoring default tuning.", error);
        resetTuning();
        renderObjectTuner();
        resetWorld();
      }

      if (selectedMode === "daily") {
        dailyAttemptDayToRefund = todayKeyUtc();
        consumeDailyAttempt(dailyAttemptDayToRefund);
      }

      gameState = "countdown";
      showCountdown("3");
      hideOverlay();
      ecosystem?.renderPanel?.();
      refreshLobbyUi();
    } catch (error) {
      console.error("Start run failed:", error);
      if (dailyAttemptDayToRefund) {
        refundDailyAttempt(dailyAttemptDayToRefund);
      }
      activeRunSession = null;
      gameState = "ready";
      hideCountdown();
      showOverlay(
        "Sky Sprint",
        "Run start failed once due a runtime error. Tuning was reset. Press Start Run again.",
        "Start Run",
        { showLobby: true }
      );
    } finally {
      runStartInProgress = false;
      overlayButtonEl.disabled = false;
    }
  }

  function endRun(reason = "summit") {
    gameState = "finished";
    hideCountdown();
    player.ziplineId = null;
    player.ledgeGrab.active = false;

    // Test play short-circuit: never submit, just show a stripped-down
    // post-run panel with the time + summit/lives outcome. Stay in test
    // mode so the 'Run Again' button replays the same level.
    if (_testPlayActive) {
      const isSummit = reason === "summit";
      _lastPostRunMeta = {
        kind: isSummit ? "summit" : "lives",
        timeMs: Math.round(Math.max(0, elapsedTime) * 1000),
        peakPx: peakHeight,
        deaths: runDeaths,
        blemishReason: null,
        isTest: true,
        testLevelName: _testPlayMeta?.levelName || "test",
      };
      stopCelebration();
      clearSummitBanner();
      if (isSummit) startSummitCelebration();
      _hideTestBadge();
      showPostRunScreen(_lastPostRunMeta);
      return;
    }

    if (activeRunSession && ecosystem?.submitRunResult) {
      const elapsedSeconds = Math.max(0, elapsedTime);
      const raceScore = reason === "summit" ? Math.round(summitGoalPx() / Math.max(1, elapsedSeconds)) : Math.round(peakHeight);
      ecosystem.submitRunResult({
        runId: activeRunSession.runId,
        scoreRaw: raceScore,
        durationMs: Math.round(elapsedSeconds * 1000),
        endReason: activeRunBlemished ? `${reason}|blemish:${activeRunBlemishReason || "yes"}` : reason,
        modeCode: activeRunSession.modeCode ?? runModeCode,
        // Drives the "Overall" leaderboard ranking server-side
        // (lives DESC, time ASC). Clamp to >= 0 so a 'lives' end
        // reason that races a death tick can't post a negative.
        livesRemaining: Math.max(0, lives | 0),
      });
    }
    activeRunSession = null;
    ecosystem?.renderPanel?.();

    if (reason === "lives") {
      stopCelebration();
      clearSummitBanner();
      updateFailedHeightRecord(peakHeight);
      _lastPostRunMeta = {
        kind: "lives",
        timeMs: Math.round(elapsedTime * 1000),
        peakPx: peakHeight,
        deaths: runDeaths,
        blemishReason: activeRunBlemished
          ? activeRunBlemishReason || "non-standard advantage"
          : null,
      };
      showPostRunScreen(_lastPostRunMeta);
      refreshLobbyUi();
      return;
    }

    if (reason === "summit") {
      startSummitCelebration();
      updateSummitProgression({
        elapsedSeconds: elapsedTime,
        runDeaths,
        blemished: activeRunBlemished,
      });
      _lastPostRunMeta = {
        kind: "summit",
        timeMs: Math.round(elapsedTime * 1000),
        peakPx: peakHeight,
        deaths: runDeaths,
        blemishReason: activeRunBlemished
          ? activeRunBlemishReason || "non-standard advantage"
          : null,
      };
      // Show the rich post-run panel mid-celebration so the player still
      // sees the fireworks behind their stats. ~1.6s into the 6.2s
      // celebration is enough for the immediate emotional payoff before
      // we layer the analytical view on top.
      setTimeout(() => {
        if (gameState === "finished") {
          showPostRunScreen(_lastPostRunMeta);
        }
      }, 1600);
      // Keep the legacy summit banner visible so the canvas reads as
      // 'celebration' until the panel appears.
      const progression = playerProfile.progression;
      const cleanBestText =
        progression.bestSummitTimeSecClean !== null
          ? ` Best Clean: ${formatSeconds(progression.bestSummitTimeSecClean)}.`
          : " No clean summit yet.";
      setSummitBanner(
        `Finish time: ${formatSeconds(elapsedTime)} | Deaths: ${runDeaths}.${cleanBestText}`,
      );
      hideOverlay();
      refreshLobbyUi();
      return;
    }

    stopCelebration();
    clearSummitBanner();
    _lastPostRunMeta = {
      kind: "lives",
      timeMs: Math.round(elapsedTime * 1000),
      peakPx: peakHeight,
      deaths: runDeaths,
      blemishReason: null,
    };
    showPostRunScreen(_lastPostRunMeta);
    refreshLobbyUi();
  }

  function loseLife() {
    if (gameState !== "running") {
      return;
    }

    runDeaths += 1;
    lives = Math.max(0, lives - 1);
    cameraShake = Math.min(18, cameraShake + 10);
    hitstopTimer = Math.max(hitstopTimer, HITSTOP_DAMAGE_SECONDS);

    if (lives <= 0) {
      updateHud();
      endRun("lives");
      return;
    }

    resetPlayerToCheckpoint(true);
    updateHud();
  }
  function spawnPlatformRow() {
    const altitude = Math.max(0, -highestGeneratedY);
    const biome = biomeForAltitude(altitude);
    const curve = difficultyCurveForAltitude(altitude);
    const heightDifficulty = clamp(altitude / HEIGHT_DIFFICULTY_RAMP_PX, 0, 1);
    // Drive difficulty/early-ramp from altitude rather than wall-clock time so the
    // level shape is purely a function of seed+altitude — required for two players
    // on the same daily seed (and for offline pre-bake) to see identical layouts.
    const difficulty = clamp(heightDifficulty * 0.8 + curve.eased * 0.2, 0, 1);
    const earlyRamp = clamp(altitude / EARLY_RAMP_PIXELS, 0, 1);
    routeChallengeHeat = Math.max(0, routeChallengeHeat - lerp(0.36, 0.2, curve.eased));

    // Snapshot the previous-row reachability anchors before any updates so
    // we can validate this row against them. lastSpawnX tracks the previous
    // main platform; lastBranchSpawnX tracks the last placed branch (or its
    // decayed converge-toward-main tracker once the branch path dies out).
    const prevMainX = lastSpawnX;
    const prevBranchX = Number.isFinite(lastBranchSpawnX) ? lastBranchSpawnX : null;
    // A branch path is "alive" while we're still close enough to the last
    // actual side platform that the player could realistically be standing
    // on it. After ~3 rows without a branch the tracker has decayed too far
    // to be a meaningful reachability anchor anyway.
    const prevBranchAlive = prevBranchX !== null && rowsSinceBranchPath < 3;

    const platformGapScale = getTuning("global.platformGapScale", 1);
    const platformWidthScale = getTuning("global.platformWidthScale", 1);
    const objSizeScale = sizeScale();
    const objSpeedScale = speedScale();
    const widthScale = platformWidthScale * objSizeScale * curve.widthScale;

    const yMin = [82, 90, 98, 104][biome];
    const yMax = [108, 126, 140, 154][biome];
    const rawYGap =
      randomRange(lerp(yMin, yMin + 14, difficulty), lerp(yMax, yMax + 20, difficulty)) * platformGapScale * curve.gapScale;
    // Cap vertical gap so a single jump from rest can always clear it.
    const yGap = Math.min(rawYGap, MAX_REACH_VERTICAL);
    const y = highestGeneratedY - yGap;

    const margin = 24;
    const minWidth = lerp(176, 106, difficulty) * widthScale;
    const maxWidth = lerp(228, 154, difficulty) * widthScale;
    const maxAllowedWidth = Math.max(90, viewportWidth - margin * 2 - 8);
    const width = clamp(randomRange(minWidth, maxWidth), 84, maxAllowedWidth);

    // Tighten high-difficulty shift slightly: 242 px center-to-center sat
    // right at the limit of a basic single jump; 215 leaves margin for
    // imperfect approach speed without sapping the high-altitude challenge.
    const maxShift = lerp(160, 215, difficulty) * curve.shiftScale;
    const minX = margin + width * 0.5;
    const maxX = viewportWidth - margin - width * 0.5;
    let x = clamp(lastSpawnX + randomRange(-maxShift, maxShift), minX, maxX);
    // Guarantee the new main is reachable from the previous main no matter
    // what the curve.shiftScale or platform-width clamp did to the draw.
    if (Math.abs(x - prevMainX) > MAX_REACH_HORIZONTAL) {
      const dir = x >= prevMainX ? 1 : -1;
      x = clamp(prevMainX + dir * MAX_REACH_HORIZONTAL, minX, maxX);
    }

    let mainType = "static";
    let mainSurface = "normal";

    const safeBiomeOnewayBias = [0, 0.03, 0.06, 0.09][biome];
    const safeBiomeMovingBias = [0.02, 0.05, 0.08, 0.1][biome];
    let onewayChance = spawnChance(
      (curve.safeOnewayBase + safeBiomeOnewayBias) * earlyRamp,
      getTuning("platforms.onewayChanceMultiplier", 1)
    );
    let movingChance = spawnChance(
      (curve.safeMovingBase + safeBiomeMovingBias) * earlyRamp,
      getTuning("platforms.movingChanceMultiplier", 1)
    );
    const totalMainChance = onewayChance + movingChance;
    if (totalMainChance > 0.64) {
      const scaleDown = 0.64 / totalMainChance;
      onewayChance *= scaleDown;
      movingChance *= scaleDown;
    }

    const r = rand();
    if (r < onewayChance) {
      mainType = "oneway";
    } else if (r < onewayChance + movingChance) {
      mainType = "moving";
    }

    if (biome >= 1) {
      const surfaceRoll = rand();
      const iceChance = spawnChance(curve.safeSurfaceBase * 0.54 * earlyRamp, getTuning("surfaces.iceChanceMultiplier", 1));
      const conveyorChance = spawnChance(
        curve.safeSurfaceBase * 0.72 * earlyRamp,
        getTuning("surfaces.conveyorChanceMultiplier", 1)
      );
      if (surfaceRoll < iceChance) {
        mainSurface = "ice";
      } else if (surfaceRoll < iceChance + conveyorChance) {
        mainSurface = rand() < 0.5 ? "conveyorL" : "conveyorR";
      }
    }

    const movingAmpScale = getTuning("platforms.movingAmplitudeScale", 1) * objSizeScale;
    const movingSpeedScale = getTuning("platforms.movingSpeedScale", 1) * objSpeedScale * curve.moveTempoScale;
    const mainPlatform = addPlatform({
      x,
      y,
      width,
      type: mainType,
      surface: mainSurface,
      moveAmp: mainType === "moving" ? randomRange(28, 70 + difficulty * 34) * movingAmpScale : 0,
      moveSpeed: mainType === "moving" ? randomRange(0.85, 1.9 + difficulty * 0.5) * movingSpeedScale : 0,
    });

    let sidePlatform = null;
    const sidePathMultiplier = clamp(getTuning("platforms.sidePlatformChanceMultiplier", 1), 0, 3);
    const baseBranchChance = curve.branchChance;
    const branchChance = clamp(baseBranchChance * sidePathMultiplier, 0.45, 0.99);
    const forceBranch = rowsSinceBranchPath >= 1;
    if (forceBranch || rand() < branchChance) {
      const sideWidth = clamp(randomRange(width * 0.5, width * 0.78), 72, Math.max(78, viewportWidth - margin * 2 - 8));
      const branchMinX = margin + sideWidth * 0.5;
      const branchMaxX = viewportWidth - margin - sideWidth * 0.5;
      const desiredDirection = Number.isFinite(lastBranchSpawnX)
        ? Math.sign(lastBranchSpawnX - x) || (rand() < 0.5 ? -1 : 1)
        : rand() < 0.5
          ? -1
          : 1;
      const branchAnchor =
        Number.isFinite(lastBranchSpawnX) && rowsSinceBranchPath < 4
          ? lastBranchSpawnX
          : x + desiredDirection * randomRange(138, 220);
      const branchShift = lerp(92, 188, difficulty);
      let sideX = clamp(branchAnchor + randomRange(-branchShift, branchShift), branchMinX, branchMaxX);
      const desiredGap = clamp((width + sideWidth) * 0.46, 120, 260);
      if (Math.abs(sideX - x) < desiredGap) {
        sideX = clamp(x + desiredDirection * desiredGap, branchMinX, branchMaxX);
      }
      if (Math.abs(sideX - x) < desiredGap * 0.72) {
        const fallbackDirection = sideX <= x ? -1 : 1;
        sideX = clamp(x + fallbackDirection * desiredGap, branchMinX, branchMaxX);
      }
      // Reachability guarantee for branch-walking players: keep the new
      // branch within a single jump of the previous branch's last position
      // (or the new main, whichever the player was on). Without this clamp,
      // the branch can drift sideways across rows and strand the player.
      if (prevBranchAlive && Math.abs(sideX - prevBranchX) > MAX_REACH_HORIZONTAL) {
        const dir = sideX >= prevBranchX ? 1 : -1;
        sideX = clamp(prevBranchX + dir * MAX_REACH_HORIZONTAL, branchMinX, branchMaxX);
      }

      const sideY = y + randomRange(-22, 18);
      const riskBiomeOnewayBias = [0.02, 0.06, 0.1, 0.14][biome];
      const riskBiomeMovingBias = [0.04, 0.1, 0.14, 0.18][biome];
      let sideOnewayChance = spawnChance(
        (curve.riskOnewayBase + riskBiomeOnewayBias) * earlyRamp,
        getTuning("platforms.onewayChanceMultiplier", 1)
      );
      let sideMovingChance = spawnChance(
        (curve.riskMovingBase + riskBiomeMovingBias) * earlyRamp,
        getTuning("platforms.movingChanceMultiplier", 1)
      );
      const sideTypeTotal = sideOnewayChance + sideMovingChance;
      if (sideTypeTotal > 0.9) {
        const scaleDown = 0.9 / sideTypeTotal;
        sideOnewayChance *= scaleDown;
        sideMovingChance *= scaleDown;
      }
      const sideRoll = rand();
      const sideType = sideRoll < sideOnewayChance ? "oneway" : sideRoll < sideOnewayChance + sideMovingChance ? "moving" : "static";
      sidePlatform = addPlatform({
        x: sideX,
        y: sideY,
        width: sideWidth,
        type: sideType,
        surface:
          rand() < spawnChance(curve.riskSurfaceBase * 0.9 * earlyRamp, getTuning("surfaces.conveyorChanceMultiplier", 1)) && biome >= 1
            ? rand() < 0.5
              ? "conveyorL"
              : "conveyorR"
            : "normal",
        moveAmp: sideType === "moving" ? randomRange(18, 50) * movingAmpScale : 0,
        moveSpeed: sideType === "moving" ? randomRange(0.9, 2.05) * movingSpeedScale : 0,
      });
      lastBranchSpawnX = sidePlatform.x;
      rowsSinceBranchPath = 0;
    } else {
      // No branch this row. If a player is still standing on a recent
      // branch's last platform AND they cannot reach the new main from
      // there, drop a small stitch platform between them so the branch
      // path doesn't dead-end into a void. Placed slightly below the new
      // main so it reads as a connector, not a parallel rail.
      if (prevBranchAlive && Math.abs(prevBranchX - x) > MAX_REACH_HORIZONTAL) {
        const stitchWidth = 132;
        const stitchMinX = margin + stitchWidth * 0.5;
        const stitchMaxX = viewportWidth - margin - stitchWidth * 0.5;
        const stitchX = clamp((prevBranchX + x) * 0.5, stitchMinX, stitchMaxX);
        addPlatform({
          x: stitchX,
          y: y + 14,
          width: stitchWidth,
          type: "static",
          surface: "normal",
        });
      }
      rowsSinceBranchPath += 1;
      if (Number.isFinite(lastBranchSpawnX)) {
        // Bias the branch tracker more strongly toward the main so the
        // branch path visibly converges within ~2-3 rows instead of
        // lingering at the edge of reach for a long tail. 0.5 means half
        // the remaining offset is collapsed each row.
        lastBranchSpawnX = clamp(lerp(lastBranchSpawnX, x, 0.5), minX, maxX);
      }
    }

    const safeRoutePlatform = mainPlatform;
    const riskRoutePlatform = sidePlatform ?? mainPlatform;
    let rowChallengeBudget = curve.challengeBudget;
    const rowPressureMultiplier = clamp(1 - routeChallengeHeat * 0.18, 0.45, 1);
    const challengeIntensity = lerp(0.62, 0.44, curve.eased);
    let spentChallengeThisRow = false;

    function canSpendChallenge(cost = 1) {
      return rowChallengeBudget >= cost;
    }

    function spendChallenge(cost = 1) {
      rowChallengeBudget -= cost;
      routeChallengeHeat = clamp(routeChallengeHeat + cost * challengeIntensity, 0, 5);
      spentChallengeThisRow = true;
    }

    function challengeSpawnChance(base, tuningMultiplier = 1, cost = 1) {
      if (!canSpendChallenge(cost)) {
        return 0;
      }
      return spawnChance(base * rowPressureMultiplier * earlyRamp, tuningMultiplier);
    }

    function threatHostPlatform() {
      if (riskRoutePlatform && rand() < curve.riskRouteBias) {
        return riskRoutePlatform;
      }
      if (safeRoutePlatform && rand() < curve.safeRouteThreatShare) {
        return safeRoutePlatform;
      }
      return riskRoutePlatform ?? safeRoutePlatform;
    }

    if (
      biome >= 1 &&
      curve.allowCrumble &&
      rand() < challengeSpawnChance(0.16 + difficulty * 0.12, getTuning("platforms.crumblyChanceMultiplier", 1))
    ) {
      const crumbWidth = clamp(randomRange(width * 0.44, width * 0.68), 64, Math.max(72, viewportWidth - margin * 2 - 8));
      const crumbHost = threatHostPlatform();
      const crumbX = clamp(
        crumbHost.x + (rand() < 0.5 ? -1 : 1) * randomRange(66, 172),
        margin + crumbWidth * 0.5,
        viewportWidth - margin - crumbWidth * 0.5
      );
      addPlatform({
        x: crumbX,
        y: y + randomRange(-22, 18),
        width: crumbWidth,
        type: "crumbly",
      });
      spendChallenge(1);
    }

    if (
      biome >= 2 &&
      curve.allowBlink &&
      rand() < challengeSpawnChance(0.15 + difficulty * 0.12, getTuning("platforms.blinkChanceMultiplier", 1))
    ) {
      const blinkWidth = clamp(randomRange(width * 0.42, width * 0.64), 62, Math.max(70, viewportWidth - margin * 2 - 8));
      const blinkHost = threatHostPlatform();
      const blinkX = clamp(
        blinkHost.x + (rand() < 0.5 ? -1 : 1) * randomRange(64, 166),
        margin + blinkWidth * 0.5,
        viewportWidth - margin - blinkWidth * 0.5
      );
      const blinkCycleSpeed = Math.max(0.1, getTuning("platforms.blinkCycleSpeedScale", 1) * objSpeedScale);
      const blinkCycle = randomRange(2.1, 2.9) / blinkCycleSpeed;
      addPlatform({
        x: blinkX,
        y: y + randomRange(-14, 22),
        width: blinkWidth,
        type: "blink",
        blinkCycle,
        blinkVisibleDuration: blinkCycle * randomRange(0.44, 0.62),
      });
      spendChallenge(1);
    }

    if (biome >= 1 && rand() < spawnChance((0.22 + (1 - curve.eased) * 0.08) * earlyRamp, getTuning("assists.springChanceMultiplier", 1))) {
      const springHost = rowChallengeBudget <= 1 ? safeRoutePlatform : riskRoutePlatform;
      addAssist({
        type: "spring",
        x: springHost.x + randomRange(-springHost.width * 0.22, springHost.width * 0.22),
        y: springHost.y - 1,
        width: 34 * objSizeScale,
        platformId: springHost.id,
        offsetX: randomRange(-springHost.width * 0.22, springHost.width * 0.22),
        offsetY: -1,
      });
      routeChallengeHeat = Math.max(0, routeChallengeHeat - 0.18);
    }

    if (
      biome >= 2 &&
      curve.allowBounce &&
      rand() < spawnChance((0.12 + difficulty * 0.1) * earlyRamp, getTuning("assists.bounceChanceMultiplier", 1))
    ) {
      const targetPlatform = riskRoutePlatform;
      addAssist({
        type: "bounce",
        direction: rand() < 0.5 ? -1 : 1,
        x: targetPlatform.x,
        y: targetPlatform.y - 1,
        width: 34 * objSizeScale,
        platformId: targetPlatform.id,
        offsetX: randomRange(-targetPlatform.width * 0.25, targetPlatform.width * 0.25),
        offsetY: -1,
      });
    }

    if (
      biome >= 2 &&
      curve.allowLauncher &&
      rand() < spawnChance((0.1 + difficulty * 0.1) * earlyRamp, getTuning("assists.launcherChanceMultiplier", 1))
    ) {
      addAssist({
        type: "launcher",
        direction: rand() < 0.5 ? -1 : 1,
        x: riskRoutePlatform.x,
        y: riskRoutePlatform.y - 1,
        width: 36 * objSizeScale,
        platformId: riskRoutePlatform.id,
        offsetX: randomRange(-riskRoutePlatform.width * 0.2, riskRoutePlatform.width * 0.2),
        offsetY: -1,
      });
    }

    if (
      biome >= 1 &&
      curve.allowZones &&
      rand() < challengeSpawnChance(0.11 + difficulty * 0.1, getTuning("zones.zoneChanceMultiplier", 1))
    ) {
      const windShare = clamp(getTuning("zones.windShare", 0.5), 0, 1);
      const lowGravityMin = clamp(getTuning("zones.lowGravityMin", 0.52), 0.1, 1);
      const lowGravityMax = clamp(getTuning("zones.lowGravityMax", 0.7), lowGravityMin, 1);
      const zoneHost = threatHostPlatform();
      if (rand() < windShare) {
        const windSizeScale = getTuning("zones.windZoneSizeScale", 1);
        addZone({
          type: "wind",
          x: clamp(zoneHost.x - randomRange(36, 58), 14, viewportWidth - 134),
          y: zoneHost.y - randomRange(142, 96),
          width: randomRange(120, 176) * objSizeScale * windSizeScale,
          height: randomRange(84, 122) * objSizeScale * windSizeScale,
          fx: randomRange(-140, 140),
          fy: -randomRange(120, 310),
          originY: zoneHost.y - 110,
        });
      } else {
        const lowGravSizeScale = getTuning("zones.lowGravZoneSizeScale", 1);
        addZone({
          type: "lowgrav",
          x: clamp(zoneHost.x - randomRange(42, 68), 14, viewportWidth - 154),
          y: zoneHost.y - randomRange(138, 92),
          width: randomRange(130, 194) * objSizeScale * lowGravSizeScale,
          height: randomRange(92, 132) * objSizeScale * lowGravSizeScale,
          gravityScale: randomRange(lowGravityMin, lowGravityMax),
          originY: zoneHost.y - 100,
        });
      }
      spendChallenge(1);
    }

    if (
      biome >= 2 &&
      curve.allowTraversal &&
      rand() < challengeSpawnChance(0.14 + difficulty * 0.12, getTuning("traversal.stickyWallChanceMultiplier", 1))
    ) {
      const side = rand() < 0.5 ? -1 : 1;
      const wallHeightScale = getTuning("traversal.stickyWallHeightScale", 1) * objSizeScale;
      const wallHeight = randomRange(112, 178) * wallHeightScale;
      const wallHost = threatHostPlatform();
      const wallX = clamp(
        wallHost.x + side * (wallHost.width * 0.5 + randomRange(24, 42)),
        20,
        viewportWidth - 20
      );
      addStickyWall({
        x: wallX,
        y: wallHost.y - wallHeight * 0.5 + randomRange(-26, 20),
        width: 16 * objSizeScale * getTuning("traversal.stickyWallWidthScale", 1),
        height: wallHeight,
        originY: wallHost.y - wallHeight * 0.5,
      });
      spendChallenge(1);
    }

    if (
      biome >= 2 &&
      curve.allowTraversal &&
      rand() < challengeSpawnChance(0.1 + difficulty * 0.12, getTuning("traversal.ziplineChanceMultiplier", 1))
    ) {
      const zipHost = threatHostPlatform();
      const x1 = clamp(zipHost.x + randomRange(-42, 42), 30, viewportWidth - 30);
      const x2 = clamp(x1 + (rand() < 0.5 ? -1 : 1) * randomRange(150, 242), 30, viewportWidth - 30);
      const y1 = y + randomRange(52, 80);
      const y2 = y - randomRange(56, 122);
      addZipline({
        x1,
        y1,
        x2,
        y2,
        speed: randomRange(420, 560) * getTuning("traversal.ziplineSpeedScale", 1) * objSpeedScale,
        originY: Math.min(y1, y2),
      });
      spendChallenge(1);
    }

    if (biome >= 1 && rand() < challengeSpawnChance(0.14 + difficulty * 0.14, getTuning("hazards.sawChanceMultiplier", 1))) {
      const sawRadiusScale = getTuning("hazards.sawRadiusScale", 1) * objSizeScale;
      const sawSpeedScale = getTuning("hazards.sawSpeedScale", 1) * objSpeedScale * curve.moveTempoScale;
      const sawHost = threatHostPlatform();
      const baseX = clamp(sawHost.x + randomRange(-120, 120), 36, viewportWidth - 36);
      addHazard({
        kind: "saw",
        x: baseX,
        y: y - randomRange(28, 74),
        baseX,
        // Path distance is now its own scale, decoupled from object size.
        // (Previously moveAmp scaled with global.objectSizeScale, which
        // grew the radius AND the swing in lockstep.)
        moveAmp: randomRange(30, 120) * getTuning("hazards.sawAmplitudeScale", 1),
        moveSpeed: randomRange(0.9, 2.2) * sawSpeedScale,
        radius: randomRange(10, 15) * sawRadiusScale,
        t: rand() * 10,
        originY: y - 46,
      });
      spendChallenge(1);
    }

    if (
      biome >= 2 &&
      curve.allowLasers &&
      rand() < challengeSpawnChance(0.1 + difficulty * 0.14, getTuning("hazards.laserChanceMultiplier", 1))
    ) {
      const lineWidth = randomRange(140, 260) * objSizeScale * getTuning("hazards.laserLengthScale", 1);
      const laserHost = threatHostPlatform();
      const lx = clamp(laserHost.x - lineWidth * 0.5, 20, viewportWidth - 20 - lineWidth);
      const laserTempoScale = Math.max(0.1, getTuning("hazards.laserCycleSpeedScale", 1) * objSpeedScale);
      addHazard({
        kind: "laser",
        x1: lx,
        x2: lx + lineWidth,
        y: y - randomRange(40, 96),
        warnDuration: ((randomRange(0.8, 1.15) * curve.telegraphScale) / laserTempoScale) * getTuning("hazards.laserWarnDurationScale", 1),
        activeDuration: (randomRange(0.48, 0.74) / (laserTempoScale * lerp(1.04, 0.92, curve.eased))) * getTuning("hazards.laserActiveDurationScale", 1),
        cooldownDuration: (randomRange(0.7, 1.1) * lerp(1.14, 0.94, curve.eased)) / laserTempoScale,
        thickness: randomRange(5, 7) * getTuning("hazards.laserThicknessScale", 1) * objSizeScale,
        t: rand() * 4,
        originY: y - 60,
      });
      spendChallenge(1);
    }

    if (biome >= 2 && rand() < challengeSpawnChance(0.1 + difficulty * 0.12, getTuning("hazards.oscSpikeChanceMultiplier", 1))) {
      const spikeSizeScale = getTuning("hazards.oscSpikeSizeScale", 1) * objSizeScale;
      const spikeSpeedScale = getTuning("hazards.oscSpikeSpeedScale", 1) * objSpeedScale * curve.moveTempoScale;
      const spikeWidth = randomRange(40, 64) * spikeSizeScale;
      const baseY = y - randomRange(18, 56);
      const spikeHost = threatHostPlatform();
      addHazard({
        kind: "oscSpike",
        x: clamp(spikeHost.x + randomRange(-112, 112), 20, viewportWidth - 20 - spikeWidth),
        y: baseY,
        baseY,
        // Path distance now decoupled from size — Spike size and how far
        // it bobs are independent knobs.
        amp: randomRange(22, 58) * getTuning("hazards.oscSpikeAmplitudeScale", 1),
        speed: randomRange(1.2, 2.4) * spikeSpeedScale,
        width: spikeWidth,
        height: randomRange(20, 34) * spikeSizeScale,
        t: rand() * 8,
        originY: y - 40,
      });
      spendChallenge(1);
    }

    if (
      biome >= 3 &&
      curve.allowFirebar &&
      rand() < challengeSpawnChance(0.08 + difficulty * 0.12, getTuning("hazards.firebarChanceMultiplier", 1), 2)
    ) {
      const firebarLengthScale = getTuning("hazards.firebarLengthScale", 1) * objSizeScale;
      const firebarSpeedScale = getTuning("hazards.firebarSpeedScale", 1) * objSpeedScale * curve.moveTempoScale;
      const firebarHost = threatHostPlatform();
      addHazard({
        kind: "firebar",
        x: clamp(firebarHost.x + randomRange(-78, 78), 24, viewportWidth - 24),
        y: y - randomRange(46, 98),
        length: randomRange(64, 110) * firebarLengthScale,
        thickness: randomRange(9, 13) * objSizeScale * getTuning("hazards.firebarThicknessScale", 1),
        rotSpeed: randomRange(1.2, 2.5) * firebarSpeedScale * (rand() < 0.5 ? -1 : 1),
        angle: rand() * Math.PI * 2,
        originY: y - 70,
      });
      spendChallenge(2);
    }

    if (biome >= 1 && rand() < challengeSpawnChance(0.11 + difficulty * 0.1, getTuning("enemies.patrollerChanceMultiplier", 1))) {
      const patrolHost = threatHostPlatform();
      addEnemy({
        kind: "patroller",
        platformId: patrolHost.id,
        x: patrolHost.x,
        y: patrolHost.y - 12,
        radius: 12 * objSizeScale * getTuning("enemies.patrollerSizeScale", 1),
        dir: rand() < 0.5 ? -1 : 1,
        speed: randomRange(76, 122) * getTuning("enemies.patrollerSpeedScale", 1) * objSpeedScale,
        originY: patrolHost.y - 12,
      });
      spendChallenge(1);
    }

    if (
      biome >= 2 &&
      curve.allowJumpers &&
      rand() < challengeSpawnChance(0.08 + difficulty * 0.1, getTuning("enemies.jumperChanceMultiplier", 1))
    ) {
      const jumperSpeedScale = getTuning("enemies.jumperSpeedScale", 1) * objSpeedScale * curve.moveTempoScale;
      const jumperTempoScale = Math.max(0.2, jumperSpeedScale);
      const host = threatHostPlatform();
      addEnemy({
        kind: "jumper",
        platformId: host.id,
        x: host.x + randomRange(-host.width * 0.25, host.width * 0.25),
        y: host.y - 12,
        radius: 11 * objSizeScale * getTuning("enemies.jumperSizeScale", 1),
        vy: 0,
        vx: randomRange(-42, 42) * jumperSpeedScale,
        jumpTimer: randomRange(0.6, 1.25) / jumperTempoScale,
        jumpInterval: randomRange(1.1, 1.8) / jumperTempoScale,
        airborne: false,
        // jumpScale combines cadence (speed) and per-jump height —
        // multiplying by jumperHeightScale lets the dev tune height
        // independently of cadence.
        jumpScale: jumperSpeedScale * getTuning("enemies.jumperHeightScale", 1),
        originY: host.y - 12,
      });
      spendChallenge(1);
    }

    if (
      biome >= 2 &&
      curve.allowShooters &&
      rand() < challengeSpawnChance(0.07 + difficulty * 0.1, getTuning("enemies.shooterChanceMultiplier", 1))
    ) {
      const shooterCadenceScale = Math.max(
        0.2,
        getTuning("enemies.shooterCadenceScale", 1) * objSpeedScale * lerp(0.76, 1.08, curve.eased)
      );
      const shooterHost = threatHostPlatform();
      addEnemy({
        kind: "shooter",
        platformId: shooterHost.id,
        x: shooterHost.x + randomRange(-shooterHost.width * 0.2, shooterHost.width * 0.2),
        y: shooterHost.y - 12,
        radius: 11 * objSizeScale * getTuning("enemies.shooterSizeScale", 1),
        cooldown: randomRange(1.2, 2.2) / shooterCadenceScale,
        interval: randomRange(2.2, 3.1) / shooterCadenceScale,
        chargeTime: (randomRange(0.45, 0.72) / shooterCadenceScale) * getTuning("enemies.shooterChargeTimeScale", 1),
        originY: shooterHost.y - 12,
      });
      spendChallenge(1);
    }

    if (
      biome >= 3 &&
      curve.allowChasers &&
      rand() < challengeSpawnChance(0.05 + difficulty * 0.08, getTuning("enemies.chaserChanceMultiplier", 1), 2)
    ) {
      const chaserScale = getTuning("enemies.chaserSpeedScale", 1) * objSpeedScale * curve.moveTempoScale;
      const chaserHost = threatHostPlatform();
      addEnemy({
        kind: "chaser",
        x: clamp(chaserHost.x + randomRange(-180, 180), 24, viewportWidth - 24),
        y: y - randomRange(90, 170),
        radius: 12 * objSizeScale * getTuning("enemies.chaserSizeScale", 1),
        vx: randomRange(-40, 40) * chaserScale,
        vy: randomRange(-30, 30) * chaserScale,
        originY: y - 120,
      });
      spendChallenge(2);
    }

    if (!spentChallengeThisRow) {
      routeChallengeHeat = Math.max(0, routeChallengeHeat - 0.22);
    }

    highestGeneratedY = y;
    lastSpawnX = x;
  }

  function ensureGenerated() {
    if (worldFromSnapshot) {
      return;
    }
    const targetY = cameraY - viewportHeight * 1.7;
    while (highestGeneratedY > targetY) {
      spawnPlatformRow();
    }
  }

  // Eagerly generate every row up to (and slightly past) the summit. Used at
  // run-start when we want a complete, deterministic level — required for the
  // snapshot serializer and, eventually, for offline pre-baking on the server.
  function generateFullLevel() {
    const targetY = finishLineY() - 240;
    let safety = 4096;
    while (highestGeneratedY > targetY && safety-- > 0) {
      spawnPlatformRow();
    }
    // CRITICAL: once we've eagerly generated the entire level, treat it
    // as a fixed (snapshot-equivalent) world. The runtime cleanupWorld
    // function prunes anything outside [cameraY ± a few viewports] every
    // frame for the streaming-generation path; without this flag, that
    // prune nukes every platform above ~217m on the very first frame
    // (cameraY at start ≈ -370, prune top = cameraY − 1800 = -2170, any
    // platform with y < -2170 disappears) and ensureGenerated never
    // refills them because highestGeneratedY already shows we 'reached'
    // the summit.  Result: the climb dead-ends around 213m.  Setting the
    // flag here makes cleanupWorld bail out of platform pruning, matching
    // the loadWorldFromSnapshot path.
    worldFromSnapshot = true;

    if (playerProfile.developerMode) {
      const issues = validateLevelReachability();
      if (issues.length > 0) {
        console.warn(
          `[level-validator] ${issues.length} unreachable gap${issues.length === 1 ? "" : "s"} found:`,
          issues,
        );
      } else {
        console.log("[level-validator] all rows reachable ✓");
      }
    }
  }

  // ──────────────────────────────────────────────────────────────────────
  // Reachability validator
  // ──────────────────────────────────────────────────────────────────────
  // Earlier version did bucket-to-bucket checks. That was *necessary* but
  // not sufficient: if a row had platforms A (left) and B (right), and the
  // row above only had platform C reachable from B, the player landing on
  // A could be stranded (A isn't reachable from B if they're too far
  // apart) while the validator still reported "row is reachable".
  //
  // This version builds an undirected reachability graph over every
  // platform (edge iff a single jump can cross between them in either
  // direction) and BFSes from the start platform. The level is winnable
  // iff at least one platform within 250 px of the summit y is reached.
  // Anything not reached is an orphan — a platform the player could land
  // on that has no escape.
  //
  // Single-jump bounds (conservative single-jump-from-rest envelope plus
  // a small margin for entering the jump at full speed):
  const VALIDATOR_JUMP_REACH_VERTICAL = 180;
  const VALIDATOR_JUMP_REACH_HORIZONTAL = 250;
  const VALIDATOR_BUCKET_TOLERANCE = 36;

  function validateLevelReachability() {
    if (!Array.isArray(platforms) || platforms.length === 0) return [];

    // Pick start platform: largest y (= lowest altitude) — this is p1
    // unless something has gone very wrong with resetWorld.
    const start = platforms.reduce(
      (acc, p) => (p.y > acc.y ? p : acc),
      platforms[0],
    );
    const summitY = finishLineY();

    // Adjacency: each platform's list of single-jump neighbours.
    // Undirected because once the player has reached P, they can drop OR
    // hop OR jump up to reach Q.
    const adj = new Map();
    for (const p of platforms) adj.set(p, []);
    for (let i = 0; i < platforms.length; i += 1) {
      const p = platforms[i];
      for (let j = i + 1; j < platforms.length; j += 1) {
        const q = platforms[j];
        const dy = Math.abs(p.y - q.y);
        const dx = Math.abs(q.x - p.x);
        const edgeDx = Math.max(0, dx - 0.5 * (p.width + q.width));
        if (
          dy <= VALIDATOR_JUMP_REACH_VERTICAL &&
          edgeDx <= VALIDATOR_JUMP_REACH_HORIZONTAL
        ) {
          adj.get(p).push(q);
          adj.get(q).push(p);
        }
      }
    }

    // BFS from start.
    const visited = new Set([start]);
    const queue = [start];
    while (queue.length > 0) {
      const cur = queue.shift();
      for (const next of adj.get(cur)) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }

    // Highest altitude reached by the BFS frontier.
    let highestReachedY = start.y;
    for (const v of visited) {
      if (v.y < highestReachedY) highestReachedY = v.y;
    }
    // Allow a 250 px tolerance around the summit y so a platform placed
    // *near* the finish line counts as "summit reached".
    const summitReachable = highestReachedY <= summitY + 250;

    // If summit is reachable, no issue.
    if (summitReachable) return [];

    // Otherwise: find the lowest unreached platform — that's the bottleneck
    // immediately above where the player is stranded.
    const unreached = [];
    for (const p of platforms) {
      if (!visited.has(p)) {
        unreached.push(p);
      }
    }
    // Sort by altitude ascending (largest y first since y is negative going up).
    unreached.sort((a, b) => b.y - a.y);
    const lowestUnreached = unreached[0] || null;

    // Single "issue" object per validation pass — the level is or isn't
    // winnable. Bucket-level detail is in the per-platform sample.
    return [{
      fromAltMeters: pxToMeters(-highestReachedY),
      toAltMeters: lowestUnreached
        ? pxToMeters(-lowestUnreached.y)
        : pxToMeters(-summitY),
      dy: lowestUnreached
        ? Math.round(highestReachedY - lowestUnreached.y)
        : null,
      bestDy: 0,
      bestEdgeDx: 0,
      summitAltMeters: pxToMeters(-summitY),
      reachedCount: visited.size,
      totalCount: platforms.length,
      unreachedCount: unreached.length,
      // First few unreached platforms so we can see what's orphaned.
      unreachedSample: unreached.slice(0, 8).map((p) => ({
        x: Math.round(p.x),
        y: Math.round(p.y),
        altMeters: pxToMeters(-p.y),
        type: p.type,
        width: Math.round(p.width),
      })),
    }];
  }

  function updatePlatforms(dt) {
    for (const platform of platforms) {
      platform.dx = 0;

      if (platform.type === "moving") {
        const previousX = platform.x;
        platform.t += dt;
        platform.x =
          platform.baseX + Math.sin(platform.t * platform.moveSpeed + platform.phase) * platform.moveAmp;

        const minX = 14 + platform.width * 0.5;
        const maxX = viewportWidth - 14 - platform.width * 0.5;
        platform.x = clamp(platform.x, minX, maxX);
        platform.dx = platform.x - previousX;
      }

      if (platform.type === "crumbly" && platform.touched && !platform.falling) {
        platform.crumbleTimer -= dt;
        if (platform.crumbleTimer <= 0) {
          platform.falling = true;
          platform.vy = 70;
          platform.respawnTimer = getTuning("platforms.crumbleRespawnSeconds", CRUMBLE_RESPAWN_SECONDS);
        }
      }

      if (platform.type === "crumbly" && platform.falling) {
        platform.vy += 1300 * dt;
        platform.y += platform.vy * dt;
        platform.respawnTimer -= dt;

        if (platform.respawnTimer <= 0) {
          platform.falling = false;
          platform.touched = false;
          platform.crumbleTimer = 0;
          platform.vy = 0;
          platform.x = platform.originX;
          platform.baseX = platform.originX;
          platform.y = platform.originY;
          platform.respawnTimer = 0;
        }
      }
    }
  }

  function laserState(hazard) {
    const cycle = hazard.warnDuration + hazard.activeDuration + hazard.cooldownDuration;
    const t = hazard.t % cycle;
    return {
      warning: t < hazard.warnDuration,
      active: t >= hazard.warnDuration && t < hazard.warnDuration + hazard.activeDuration,
      cycle,
      t,
    };
  }

  function updateHazards(dt) {
    for (const hazard of hazards) {
      if (hazard.kind === "saw") {
        hazard.t += dt;
        hazard.x = hazard.baseX + Math.sin(hazard.t * hazard.moveSpeed) * hazard.moveAmp;
      } else if (hazard.kind === "laser") {
        hazard.t += dt;
      } else if (hazard.kind === "firebar") {
        hazard.angle += hazard.rotSpeed * dt;
      } else if (hazard.kind === "oscSpike") {
        hazard.t += dt;
        hazard.y = hazard.baseY + Math.sin(hazard.t * hazard.speed) * hazard.amp;
      }
    }
  }

  function updateAssists(dt) {
    for (const assist of assists) {
      assist.pulse += dt * 6;
      if (assist.cooldown > 0) {
        assist.cooldown -= dt;
      }

      if (assist.platformId) {
        const platform = getPlatformById(assist.platformId);
        if (platform && !platform.falling) {
          assist.x = platform.x + assist.offsetX;
          assist.y = platform.y + assist.offsetY;
        }
      }
    }
  }
  function updateEnemies(dt) {
    for (const enemy of enemies) {
      if (enemy.kind === "patroller") {
        const platform = getPlatformById(enemy.platformId);
        if (!platform || platform.falling) {
          enemy.y += 480 * dt;
          continue;
        }
        enemy.y = platform.y - enemy.radius - 2;
        enemy.x += enemy.dir * enemy.speed * dt;
        const left = platform.x - platform.width * 0.5 + enemy.radius + 4;
        const right = platform.x + platform.width * 0.5 - enemy.radius - 4;
        if (enemy.x < left) {
          enemy.x = left;
          enemy.dir = 1;
        } else if (enemy.x > right) {
          enemy.x = right;
          enemy.dir = -1;
        }
      } else if (enemy.kind === "jumper") {
        const jumperScale = enemy.jumpScale ?? 1;
        const platform = getPlatformById(enemy.platformId);
        if (!platform || platform.falling) {
          enemy.airborne = true;
          enemy.vy += GRAVITY_DESCEND * dt;
          enemy.y += enemy.vy * dt;
          enemy.x += enemy.vx * dt;
          continue;
        }

        const floorY = platform.y - enemy.radius - 2;
        if (!enemy.airborne) {
          enemy.y = floorY;
          enemy.jumpTimer -= dt;
          if (enemy.jumpTimer <= 0) {
            enemy.airborne = true;
            enemy.vy = -behaviorRandomRange(670, 830) * jumperScale;
            enemy.vx = behaviorRandomRange(-84, 84) * jumperScale;
            enemy.jumpTimer = enemy.jumpInterval;
          }
        } else {
          enemy.vy += GRAVITY_DESCEND * 0.85 * dt;
          enemy.x += enemy.vx * dt;
          enemy.y += enemy.vy * dt;
          if (enemy.y >= floorY) {
            enemy.y = floorY;
            enemy.vy = 0;
            enemy.airborne = false;
          }
        }

        const left = platform.x - platform.width * 0.5 + enemy.radius + 3;
        const right = platform.x + platform.width * 0.5 - enemy.radius - 3;
        enemy.x = clamp(enemy.x, left, right);
      } else if (enemy.kind === "shooter") {
        const platform = getPlatformById(enemy.platformId);
        if (!platform || platform.falling) {
          enemy.y += 520 * dt;
          continue;
        }

        const left = platform.x - platform.width * 0.5 + enemy.radius + 4;
        const right = platform.x + platform.width * 0.5 - enemy.radius - 4;
        enemy.x = clamp(enemy.x, left, right);
        enemy.y = platform.y - enemy.radius - 2;

        enemy.cooldown -= dt;
        if (enemy.cooldown <= 0) {
          const dx = player.x - enemy.x;
          const dy = player.y - enemy.y;
          const mag = Math.hypot(dx, dy) || 1;
          const speed = behaviorRandomRange(330, 430) * getTuning("enemies.shooterProjectileSpeedScale", 1) * speedScale();
          addProjectile({
            kind: "enemyShot",
            x: enemy.x,
            y: enemy.y,
            vx: (dx / mag) * speed,
            vy: (dy / mag) * speed,
            radius: 5.5 * getTuning("enemies.projectileRadiusScale", 1) * sizeScale(),
            ttl: 4,
            originY: enemy.y,
          });
          enemy.cooldown = enemy.interval;
        }
      } else if (enemy.kind === "chaser") {
        const chaserScale = getTuning("enemies.chaserSpeedScale", 1) * speedScale();
        const dx = player.x - enemy.x;
        const dy = player.y - enemy.y;
        const dist = Math.hypot(dx, dy) || 1;
        const aggro = clamp(1 - dist / 760, 0, 1);
        const ax = (dx / dist) * (170 + aggro * 180) * chaserScale;
        const ay = (dy / dist) * (170 + aggro * 180) * chaserScale;
        enemy.vx += ax * dt;
        enemy.vy += ay * dt;
        enemy.vx *= Math.max(0, 1 - dt * 1.8);
        enemy.vy *= Math.max(0, 1 - dt * 1.8);
        const maxSpeed = (230 + aggro * 110) * chaserScale;
        const speed = Math.hypot(enemy.vx, enemy.vy) || 1;
        if (speed > maxSpeed) {
          const k = maxSpeed / speed;
          enemy.vx *= k;
          enemy.vy *= k;
        }
        enemy.x += enemy.vx * dt;
        enemy.y += enemy.vy * dt;
      }
    }
  }

  function updateProjectiles(dt) {
    for (const projectile of projectiles) {
      projectile.x += projectile.vx * dt;
      projectile.y += projectile.vy * dt;
      projectile.ttl -= dt;
    }
  }

  function pointToSegmentDistance(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq <= 0.0001) {
      const dist = Math.hypot(px - x1, py - y1);
      return { distance: dist, t: 0 };
    }
    const t = clamp(((px - x1) * dx + (py - y1) * dy) / lenSq, 0, 1);
    const cx = x1 + dx * t;
    const cy = y1 + dy * t;
    return {
      distance: Math.hypot(px - cx, py - cy),
      t,
    };
  }

  function circleRectCollision(circleX, circleY, radius, rectX, rectY, rectW, rectH) {
    const nearestX = clamp(circleX, rectX - rectW * 0.5, rectX + rectW * 0.5);
    const nearestY = clamp(circleY, rectY - rectH * 0.5, rectY + rectH * 0.5);
    const dx = circleX - nearestX;
    const dy = circleY - nearestY;
    return dx * dx + dy * dy <= radius * radius;
  }

  function rectRectCollision(ax, ay, aw, ah, bx, by, bw, bh) {
    return (
      Math.abs(ax - bx) * 2 < aw + bw &&
      Math.abs(ay - by) * 2 < ah + bh
    );
  }

  function detachFromZipline(launch = true) {
    const zipline = getZiplineById(player.ziplineId);
    player.ziplineId = null;
    if (!zipline) {
      return;
    }

    if (launch) {
      const dx = zipline.x2 - zipline.x1;
      const dy = zipline.y2 - zipline.y1;
      const len = Math.hypot(dx, dy) || 1;
      const tangentX = (dx / len) * player.zipDir;
      const tangentY = (dy / len) * player.zipDir;
      player.vx = tangentX * 320;
      player.vy = tangentY * 320 - 210;
      player.dashCharges = 1;
      player.doubleJumpUsed = false;
    }
  }

  function attachToZipline(zipline, t) {
    const higherAtStart = zipline.y1 < zipline.y2;
    player.ziplineId = zipline.id;
    player.zipT = t;
    player.zipDir = higherAtStart ? -1 : 1;
    player.vx = 0;
    player.vy = 0;
    player.onGround = false;
    player.groundPlatformId = null;
    player.groundPound = false;
    player.dashTimer = 0;
    player.ledgeGrab.active = false;
  }

  function tryAttachZipline() {
    if (player.ziplineId !== null || player.onGround || player.vy < -40) {
      return;
    }

    for (const zipline of ziplines) {
      const midY = (zipline.y1 + zipline.y2) * 0.5;
      if (midY > cameraY + viewportHeight * 2 || midY < cameraY - viewportHeight * 1.2) {
        continue;
      }

      const info = pointToSegmentDistance(player.x, player.y, zipline.x1, zipline.y1, zipline.x2, zipline.y2);
      if (info.distance <= getTuning("traversal.ziplineAttachDistance", ZIP_ATTACH_DISTANCE)) {
        attachToZipline(zipline, info.t);
        return;
      }
    }
  }

  function startDash() {
    if (player.dashCharges <= 0 || player.dashCooldown > 0 || player.ziplineId !== null) {
      return false;
    }

    const dashX = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    const dashY = input.down ? 1 : 0;
    let dx = dashX;
    let dy = dashY;
    if (dx === 0 && dy === 0) {
      dx = player.facing;
      dy = 0;
    }

    const mag = Math.hypot(dx, dy) || 1;
    player.dashDirX = dx / mag;
    player.dashDirY = dy / mag;
    player.dashTimer = DASH_TIME;
    player.dashCooldown = DASH_COOLDOWN;
    player.dashCharges -= 1;
    player.groundPound = false;
    player.vx = player.dashDirX * DASH_SPEED;
    player.vy = player.dashDirY * DASH_SPEED;
    return true;
  }

  function jump(jumpSpeed = JUMP_SPEED) {
    player.vy = -jumpSpeed;
    player.onGround = false;
    player.groundPlatformId = null;
    player.coyote = 0;
    player.jumpBuffer = 0;
    player.groundPound = false;
    player.landSquash = 0.22;
  }

  function wallJump() {
    if (!player.wallSlide || player.wallDir === 0) {
      return false;
    }
    player.vx = -player.wallDir * WALL_JUMP_SPEED_X;
    player.facing = -player.wallDir;
    player.wallSlide = false;
    player.wallDir = 0;
    player.doubleJumpUsed = false;
    jump(WALL_JUMP_SPEED_Y);
    return true;
  }

  function doubleJump() {
    if (player.doubleJumpUsed) {
      return false;
    }
    player.doubleJumpUsed = true;
    player.dashCharges = 1;
    player.vx *= 0.9;
    jump(DOUBLE_JUMP_SPEED);
    return true;
  }

  function startGroundPound() {
    if (player.onGround || player.groundPound || player.ziplineId !== null || player.dashTimer > 0) {
      return false;
    }
    player.groundPound = true;
    player.vy = Math.max(player.vy, GROUND_POUND_START_SPEED);
    player.vx *= 0.4;
    player.dashCharges = 0;
    player.doubleJumpUsed = true;
    return true;
  }

  function processLedgeGrab(dt) {
    if (!player.ledgeGrab.active) {
      return false;
    }

    const platform = getPlatformById(player.ledgeGrab.platformId);
    if (!platform || !platformIsCollidable(platform)) {
      player.ledgeGrab.active = false;
      return false;
    }

    const halfWidth = platform.width * 0.5;
    const side = player.ledgeGrab.side;
    const edgeX = platform.x + side * halfWidth;
    player.x = edgeX + side * (player.w * 0.5 - 2);
    player.y = platform.y - player.h * 0.5 + 2;
    player.vx = 0;
    player.vy = 0;
    player.onGround = false;
    player.groundPlatformId = null;
    player.coyote = 0;
    player.wallSlide = false;
    player.wallDir = side;
    player.groundPound = false;

    if (input.jumpPressed) {
      input.jumpPressed = false;
      player.ledgeGrab.active = false;
      player.y = platform.y - player.h * 0.5;
      player.vx = -side * 130;
      jump(JUMP_SPEED);
      setCheckpoint(platform);
      return true;
    }

    if (input.downPressed) {
      player.ledgeGrab.active = false;
      player.vy = 120;
      return false;
    }

    player.ledgeGrab.timer -= dt;
    if (player.ledgeGrab.timer <= 0) {
      player.ledgeGrab.active = false;
      player.y = platform.y - player.h * 0.5;
      player.vy = 0;
      player.onGround = true;
      player.groundPlatformId = platform.id;
      player.coyote = COYOTE_TIME;
      resetPlayerAbilities();
      setCheckpoint(platform);
    }

    return true;
  }

  function tryStartLedgeGrab() {
    if (player.onGround || player.vy < 80 || player.dashTimer > 0 || player.groundPound || player.ziplineId !== null) {
      return false;
    }

    const playerTop = player.y - player.h * 0.5;
    const playerBottom = player.y + player.h * 0.5;
    const playerLeft = player.x - player.w * 0.5;
    const playerRight = player.x + player.w * 0.5;

    for (const platform of platforms) {
      if (!platformIsCollidable(platform)) {
        continue;
      }

      const halfWidth = platform.width * 0.5;
      const leftEdge = platform.x - halfWidth;
      const rightEdge = platform.x + halfWidth;

      if (playerBottom < platform.y - 8 || playerTop > platform.y + 8) {
        continue;
      }

      if (input.right && playerRight >= leftEdge - 8 && playerRight <= leftEdge + 8 && player.x < platform.x) {
        player.ledgeGrab.active = true;
        player.ledgeGrab.platformId = platform.id;
        player.ledgeGrab.side = -1;
        player.ledgeGrab.timer = 0.2;
        player.vx = 0;
        player.vy = 0;
        return true;
      }

      if (input.left && playerLeft <= rightEdge + 8 && playerLeft >= rightEdge - 8 && player.x > platform.x) {
        player.ledgeGrab.active = true;
        player.ledgeGrab.platformId = platform.id;
        player.ledgeGrab.side = 1;
        player.ledgeGrab.timer = 0.2;
        player.vx = 0;
        player.vy = 0;
        return true;
      }
    }

    return false;
  }

  function applyAssist(assist) {
    assist.cooldown = getTuning("assists.triggerCooldown", 0.24);
    resetPlayerAbilities();
    player.onGround = false;
    player.groundPlatformId = null;
    player.coyote = 0;
    player.jumpBuffer = 0;
    player.ledgeGrab.active = false;

    if (assist.type === "spring") {
      player.vy = -getTuning("assists.springVerticalBoost", 1040);
      player.vx *= getTuning("assists.springHorizontalDamp", 0.7);
      cameraShake = Math.min(18, cameraShake + 5);
    } else if (assist.type === "bounce") {
      const dir = assist.direction || 1;
      player.vx = dir * getTuning("assists.bounceHorizontalBoost", 520);
      player.vy = -getTuning("assists.bounceVerticalBoost", 760);
      player.facing = dir;
      cameraShake = Math.min(18, cameraShake + 6);
    } else if (assist.type === "launcher") {
      const dir = assist.direction || 1;
      player.vx = dir * getTuning("assists.launcherHorizontalBoost", 260);
      player.vy = -getTuning("assists.launcherVerticalBoost", 1240);
      player.facing = dir;
      cameraShake = Math.min(18, cameraShake + 8);
    }
  }

  function zoneEffectsAtPlayer() {
    let fx = 0;
    let fy = 0;
    let gravityScale = 1;

    for (const zone of zones) {
      const inside =
        player.x >= zone.x &&
        player.x <= zone.x + zone.width &&
        player.y >= zone.y &&
        player.y <= zone.y + zone.height;
      if (!inside) {
        continue;
      }

      if (zone.type === "wind") {
        const windScale = getTuning("zones.windForceScale", 1);
        fx += zone.fx * windScale;
        fy += zone.fy * windScale;
      } else if (zone.type === "lowgrav") {
        gravityScale = Math.min(gravityScale, zone.gravityScale);
      }
    }

    return { fx, fy, gravityScale };
  }

  function updateZiplineRide(dt) {
    const zipline = getZiplineById(player.ziplineId);
    if (!zipline) {
      player.ziplineId = null;
      return;
    }

    const speed = zipline.speed / zipline.length;
    player.zipT += player.zipDir * speed * dt;

    const reachedEnd = player.zipT <= 0 || player.zipT >= 1;
    player.zipT = clamp(player.zipT, 0, 1);
    const t = player.zipT;
    player.x = lerp(zipline.x1, zipline.x2, t);
    player.y = lerp(zipline.y1, zipline.y2, t);
    player.vx = 0;
    player.vy = 0;
    player.onGround = false;
    player.groundPlatformId = null;
    player.groundPound = false;
    player.coyote = 0;
    player.landSquash = Math.max(0, player.landSquash - dt * 2.2);

    if (input.jumpPressed) {
      input.jumpPressed = false;
      detachFromZipline(true);
      return;
    }

    if (input.dashPressed) {
      detachFromZipline(false);
      startDash();
      return;
    }

    if (reachedEnd) {
      detachFromZipline(true);
    }
  }
  function updatePlayer(
    dt,
    {
      damageEnabled = true,
      fallPenaltyEnabled = true,
      topLockY = -Infinity,
    } = {}
  ) {
    if (player.invuln > 0) {
      player.invuln -= dt;
    }
    if (player.dropThroughTimer > 0) {
      player.dropThroughTimer -= dt;
    }
    if (player.dashCooldown > 0) {
      player.dashCooldown -= dt;
    }

    if (checkpointPulse > 0) {
      checkpointPulse = Math.max(0, checkpointPulse - dt * 1.45);
    }

    if (processLedgeGrab(dt)) {
      return;
    }

    if (player.ziplineId !== null) {
      updateZiplineRide(dt);
      return;
    }

    const horizontalInput = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    if (horizontalInput !== 0) {
      player.facing = horizontalInput > 0 ? 1 : -1;
    }

    if (input.jumpPressed) {
      player.jumpBuffer = JUMP_BUFFER;
      input.jumpPressed = false;
    }
    player.jumpBuffer = Math.max(0, player.jumpBuffer - dt);

    if (player.onGround) {
      player.coyote = COYOTE_TIME;
    } else {
      player.coyote = Math.max(0, player.coyote - dt);
    }

    const groundPlatform = getPlatformById(player.groundPlatformId);
    const groundSurface = player.onGround && groundPlatform ? groundPlatform.surface : "normal";

    if (player.onGround && groundPlatform && groundPlatform.type === "oneway" && input.down) {
      // Drop through one-way platforms on Down alone — the previous
      // gate also required a jumpBuffer (down+jump simultaneous),
      // which made drop-through effectively undiscoverable. Solid
      // (non-oneway) platforms still block — that's intentional.
      player.dropThroughTimer = 0.24;
      player.onGround = false;
      player.groundPlatformId = null;
      player.jumpBuffer = 0;
      player.y += 2;
    } else if (player.jumpBuffer > 0) {
      let jumped = false;
      if (player.coyote > 0) {
        jump(JUMP_SPEED);
        jumped = true;
      } else if (wallJump()) {
        jumped = true;
      } else if (doubleJump()) {
        jumped = true;
      }
      if (jumped) {
        player.jumpBuffer = 0;
      }
    }

    if (input.jumpReleased) {
      if (player.vy < -60) {
        player.vy *= JUMP_CUT;
      }
      input.jumpReleased = false;
    }

    if (input.downPressed) {
      startGroundPound();
    }

    if (input.dashPressed) {
      startDash();
    }

    if (player.dashTimer > 0) {
      player.dashTimer = Math.max(0, player.dashTimer - dt);
      player.vx = player.dashDirX * DASH_SPEED;
      player.vy = player.dashDirY * DASH_SPEED;
    } else {
      const moveAccel = player.onGround ? MOVE_ACCEL_GROUND : MOVE_ACCEL_AIR;
      if (horizontalInput !== 0) {
        player.vx += horizontalInput * moveAccel * dt;
      } else {
      const iceDamping = getTuning("surfaces.iceDamping", ICE_DAMPING);
      const damping = player.onGround ? (groundSurface === "ice" ? iceDamping : GROUND_DAMPING) : AIR_DAMPING;
      player.vx -= player.vx * Math.min(1, damping * dt);
    }

    if (player.onGround) {
      const conveyorSpeed = getTuning("surfaces.conveyorSpeed", 235);
      if (groundSurface === "conveyorL") {
        player.vx -= conveyorSpeed * dt;
      } else if (groundSurface === "conveyorR") {
        player.vx += conveyorSpeed * dt;
      }
    }

      const zoneEffects = zoneEffectsAtPlayer();
      player.vx += zoneEffects.fx * dt;
      player.vy += zoneEffects.fy * dt;

      let gravity = player.vy < 0 ? GRAVITY_ASCEND : GRAVITY_DESCEND;
      if (player.vy < 0 && input.jumpHeld && Math.abs(player.vy) <= APEX_VELOCITY_WINDOW) {
        gravity *= APEX_GRAVITY_MULT;
      }
      gravity *= zoneEffects.gravityScale;
      if (player.groundPound) {
        gravity = GROUND_POUND_GRAVITY * zoneEffects.gravityScale;
      }

      player.vy = Math.min(MAX_FALL + (player.groundPound ? 420 : 0), player.vy + gravity * dt);
      player.vx = clamp(player.vx, -MAX_MOVE_SPEED - 160, MAX_MOVE_SPEED + 160);
    }

    const previousY = player.y;
    player.x += player.vx * dt;
    player.y += player.vy * dt;

    if (player.y < topLockY) {
      player.y = topLockY;
      if (player.vy < 0) {
        player.vy = 0;
      }
    }

    const minX = player.w * 0.5 + 6;
    const maxX = viewportWidth - player.w * 0.5 - 6;
    player.x = clamp(player.x, minX, maxX);

    player.wallSlide = false;
    player.wallDir = 0;
    const playerLeft = player.x - player.w * 0.5;
    const playerRight = player.x + player.w * 0.5;

    for (const wall of stickyWalls) {
      if (!rectRectCollision(player.x, player.y, player.w, player.h, wall.x, wall.y, wall.width, wall.height)) {
        continue;
      }

      const wallLeft = wall.x - wall.width * 0.5;
      const wallRight = wall.x + wall.width * 0.5;
      const overlapLeft = playerRight - wallLeft;
      const overlapRight = wallRight - playerLeft;

      if (overlapLeft < overlapRight) {
        player.x -= overlapLeft;
        player.wallDir = 1;
      } else {
        player.x += overlapRight;
        player.wallDir = -1;
      }

      if (!player.onGround && player.vy > 0) {
        const pressingIntoWall =
          (player.wallDir === 1 && input.right) ||
          (player.wallDir === -1 && input.left) ||
          horizontalInput !== 0;
        if (pressingIntoWall) {
          player.wallSlide = true;
          player.vy = Math.min(player.vy, WALL_SLIDE_SPEED);
          player.groundPound = false;
          player.dashCharges = 1;
        }
      }
    }

    if (!player.onGround && player.vy > 0) {
      if (player.x <= minX + 0.5 && input.left) {
        player.wallSlide = true;
        player.wallDir = -1;
        player.vy = Math.min(player.vy, WALL_SLIDE_SPEED);
      } else if (player.x >= maxX - 0.5 && input.right) {
        player.wallSlide = true;
        player.wallDir = 1;
        player.vy = Math.min(player.vy, WALL_SLIDE_SPEED);
      }
    }

    let landedPlatform = null;
    player.onGround = false;

    const previousBottom = previousY + player.h * 0.5;
    const currentBottom = player.y + player.h * 0.5;

    if (player.vy >= 0) {
      for (const platform of platforms) {
        if (!platformIsCollidable(platform)) {
          continue;
        }
        if (platform.type === "oneway" && player.dropThroughTimer > 0) {
          continue;
        }

        const halfWidth = platform.width * 0.5;
        const overlapX =
          Math.abs(player.x - platform.x) <= halfWidth + player.w * 0.44 + LANDING_EDGE_FORGIVENESS;
        if (!overlapX) {
          continue;
        }

        if (previousBottom <= platform.y && currentBottom >= platform.y) {
          const impactVelocity = player.vy;
          const coreLandingLimit = halfWidth + player.w * 0.44;
          // Edge-forgiveness magnet: snaps players who *almost* landed
          // onto the platform's edge inward. Skip it entirely when the
          // player is leaving the same platform they were standing on
          // — otherwise walking past the edge of any platform is
          // impossible, because gravity nudges vy positive on the first
          // off-platform frame and the magnet pulls the player back.
          const walkingOffSamePlatform =
            player.groundPlatformId === platform.id;
          if (
            !walkingOffSamePlatform &&
            Math.abs(player.x - platform.x) > coreLandingLimit
          ) {
            const edgeSign = Math.sign(player.x - platform.x) || 1;
            player.x = platform.x + edgeSign * coreLandingLimit;
            player.x = clamp(player.x, minX, maxX);
          } else if (
            walkingOffSamePlatform &&
            Math.abs(player.x - platform.x) > coreLandingLimit
          ) {
            // Player has cleared the edge of the platform they were
            // standing on — let them fall.
            continue;
          }

          player.y = platform.y - player.h * 0.5;
          player.vy = 0;
          player.onGround = true;
          landedPlatform = platform;
          player.groundPlatformId = platform.id;

          if (platform.type === "crumbly" && !platform.touched) {
            platform.touched = true;
            platform.crumbleTimer = getTuning("platforms.crumbleDelaySeconds", CRUMBLE_DELAY_SECONDS);
          }

          const impact = clamp(Math.abs(impactVelocity) / 700, 0.22, 1);
          player.landSquash = Math.max(player.landSquash, impact);
          if (Math.abs(impactVelocity) > 770) {
            hitstopTimer = Math.max(hitstopTimer, HITSTOP_HARD_LAND_SECONDS);
          }

          if (player.groundPound) {
            player.groundPound = false;
            cameraShake = Math.min(18, cameraShake + GROUND_POUND_IMPACT_SHAKE);
            hitstopTimer = Math.max(hitstopTimer, 0.03);
          }
          break;
        }
      }
    }
    if (landedPlatform) {
      if (landedPlatform.type === "moving") {
        player.x += landedPlatform.dx;
        player.x = clamp(player.x, minX, maxX);
      }
      player.coyote = COYOTE_TIME;
      resetPlayerAbilities();
      setCheckpoint(landedPlatform);
    } else {
      player.groundPlatformId = null;
    }

    if (!landedPlatform && tryStartLedgeGrab()) {
      return;
    }

    const prevBottom = previousY + player.h * 0.5;
    const currBottom = player.y + player.h * 0.5;
    for (const assist of assists) {
      if (assist.cooldown > 0) {
        continue;
      }
      const overlapAssistX = Math.abs(player.x - assist.x) <= assist.width * 0.5 + player.w * 0.36;
      if (!overlapAssistX) {
        continue;
      }
      if (player.vy >= -40 && prevBottom <= assist.y + 4 && currBottom >= assist.y - 2) {
        player.y = assist.y - player.h * 0.5;
        applyAssist(assist);
        break;
      }
    }

    tryAttachZipline();

    if (damageEnabled && player.invuln <= 0) {
      for (const hazard of hazards) {
        if (hazard.kind === "saw") {
          if (circleRectCollision(hazard.x, hazard.y, hazard.radius + 2, player.x, player.y, player.w, player.h)) {
            loseLife();
            return;
          }
        } else if (hazard.kind === "laser") {
          const state = laserState(hazard);
          if (!state.active) {
            continue;
          }
          const playerLeftBox = player.x - player.w * 0.5;
          const playerRightBox = player.x + player.w * 0.5;
          const playerTopBox = player.y - player.h * 0.5;
          const playerBottomBox = player.y + player.h * 0.5;
          if (
            playerRightBox >= hazard.x1 &&
            playerLeftBox <= hazard.x2 &&
            playerBottomBox >= hazard.y - hazard.thickness &&
            playerTopBox <= hazard.y + hazard.thickness
          ) {
            loseLife();
            return;
          }
        } else if (hazard.kind === "firebar") {
          const x2 = hazard.x + Math.cos(hazard.angle) * hazard.length;
          const y2 = hazard.y + Math.sin(hazard.angle) * hazard.length;
          const distInfo = pointToSegmentDistance(player.x, player.y, hazard.x, hazard.y, x2, y2);
          const playerRadius = Math.min(player.w, player.h) * 0.34;
          if (distInfo.distance <= hazard.thickness + playerRadius) {
            loseLife();
            return;
          }
        } else if (hazard.kind === "oscSpike") {
          const spikeCenterX = hazard.x + hazard.width * 0.5;
          const spikeCenterY = hazard.y + hazard.height * 0.5;
          if (rectRectCollision(player.x, player.y, player.w, player.h, spikeCenterX, spikeCenterY, hazard.width, hazard.height)) {
            loseLife();
            return;
          }
        }
      }

      for (const enemy of enemies) {
        if (circleRectCollision(enemy.x, enemy.y, enemy.radius + 1, player.x, player.y, player.w, player.h)) {
          loseLife();
          return;
        }
      }

      for (const projectile of projectiles) {
        if (circleRectCollision(projectile.x, projectile.y, projectile.radius + 1, player.x, player.y, player.w, player.h)) {
          loseLife();
          return;
        }
      }
    }

    if (fallPenaltyEnabled && player.y > checkpoint.y + getTuning("rules.fallLifeLossDistance", FALL_LIFE_LOSS_DISTANCE)) {
      if (damageEnabled) {
        loseLife();
      } else {
        resetPlayerToCheckpoint(false);
      }
      return;
    }

    player.landSquash = Math.max(0, player.landSquash - dt * 2.8);
  }

  // Mutates `arr` in place: keeps elements where predicate(el) is truthy,
  // shrinks length. Called 120×/sec across 8 arrays — Array.filter would
  // allocate 960 arrays/sec and trigger constant GC pauses.
  function compactInPlace(arr, predicate) {
    let writeIdx = 0;
    for (let readIdx = 0; readIdx < arr.length; readIdx += 1) {
      const el = arr[readIdx];
      if (predicate(el)) {
        if (writeIdx !== readIdx) {
          arr[writeIdx] = el;
        }
        writeIdx += 1;
      }
    }
    arr.length = writeIdx;
  }

  function cleanupWorld() {
    // When the world was loaded from a snapshot the entire level lives in
    // memory and must never be pruned — only short-lived projectiles get
    // cleaned up below.
    if (worldFromSnapshot) {
      compactInPlace(projectiles, (projectile) => projectile.ttl > 0);
      return;
    }
    const pruneBottom = cameraY + viewportHeight * 2.8;
    const pruneTop = cameraY - viewportHeight * 2.2;

    compactInPlace(platforms, (platform) => {
      if (platform.type === "crumbly" && platform.falling && platform.respawnTimer > 0) {
        return true;
      }
      return platform.y > pruneTop && platform.y < pruneBottom;
    });

    compactInPlace(hazards, (hazard) => {
      const refY = hazard.originY ?? hazard.y ?? 0;
      return refY > pruneTop && refY < pruneBottom;
    });

    compactInPlace(assists, (assist) => {
      const refY = assist.y ?? 0;
      return refY > pruneTop && refY < pruneBottom;
    });

    compactInPlace(zones, (zone) => {
      const refY = zone.originY ?? zone.y;
      return refY > pruneTop && refY < pruneBottom;
    });

    compactInPlace(stickyWalls, (wall) => {
      const refY = wall.originY ?? wall.y;
      return refY > pruneTop && refY < pruneBottom;
    });

    compactInPlace(ziplines, (zipline) => {
      const refY = zipline.originY ?? Math.min(zipline.y1, zipline.y2);
      return refY > pruneTop && refY < pruneBottom;
    });

    compactInPlace(enemies, (enemy) => {
      const refY = enemy.originY ?? enemy.y;
      return refY > pruneTop && refY < pruneBottom;
    });

    compactInPlace(projectiles, (projectile) => {
      if (projectile.ttl <= 0) {
        return false;
      }
      if (projectile.y < pruneTop - 80 || projectile.y > pruneBottom + 80) {
        return false;
      }
      return true;
    });
  }

  function updateCountdown(dt) {
    worldTime += dt;

    updatePlatforms(dt);
    updateHazards(dt);
    updateAssists(dt);
    updateEnemies(dt);
    updateProjectiles(dt);
    updatePlayer(dt, {
      damageEnabled: false,
      fallPenaltyEnabled: true,
      topLockY: countdownLockY,
    });

    const lookAhead = clamp(player.vy * 0.12, -84, 24);
    const targetCamera = player.y - viewportHeight * 0.62 + lookAhead;
    cameraY += (targetCamera - cameraY) * Math.min(1, dt * 7.4);
    cameraShake = Math.max(0, cameraShake - dt * 26);

    countdownElapsed += dt;
    if (countdownElapsed < 1) {
      showCountdown("3");
    } else if (countdownElapsed < 2) {
      showCountdown("2");
    } else if (countdownElapsed < 3) {
      showCountdown("1");
    } else {
      showCountdown("GO!");
    }

    if (countdownElapsed >= COUNTDOWN_TOTAL_SECONDS) {
      gameState = "running";
      hideCountdown();
      currentHeight = 0;
      peakHeight = 0;
    }

    ensureGenerated();
    cleanupWorld();
    updateHud();
  }

  function updateRun(dt) {
    worldTime += dt;
    runElapsed += dt;
    const previousY = player.y;
    const finishY = finishLineY();

    updatePlatforms(dt);
    updateHazards(dt);
    updateAssists(dt);
    updateEnemies(dt);
    updateProjectiles(dt);
    updatePlayer(dt, {
      damageEnabled: true,
      fallPenaltyEnabled: true,
    });

    if (gameState !== "running") {
      return;
    }

    if (!raceTimerStarted && Number.isFinite(startLineY) && previousY > startLineY && player.y <= startLineY) {
      raceTimerStarted = true;
      cameraShake = Math.min(18, cameraShake + 3);
    }

    if (raceTimerStarted) {
      elapsedTime += dt;
    }

    const lookAhead = clamp(player.vy * 0.12, -88, 24);
    const targetCamera = player.y - viewportHeight * 0.62 + lookAhead;
    cameraY += (targetCamera - cameraY) * Math.min(1, dt * 7.4);
    cameraShake = Math.max(0, cameraShake - dt * 26);

    currentHeight = Math.max(0, -player.y);
    peakHeight = Math.max(peakHeight, currentHeight);
    if (raceTimerStarted && previousY > finishY && player.y <= finishY) {
      endRun("summit");
      return;
    }

    ensureGenerated();
    cleanupWorld();
    updateHud();
  }

  function update(dt) {
    // Pause everything while the dev surfaces are open — the Object
    // Editor / Edit modal cover the canvas and the dev expects the
    // world to freeze. Without this, projectiles, hazards, and the
    // run timer keep advancing in the background and a fatal hit
    // can fire the game-over screen while the dev is editing.
    if (_isDevSurfaceCapturingFocus()) {
      input.dashPressed = false;
      input.downPressed = false;
      return;
    }
    if (gameState === "countdown") {
      updateCountdown(dt);
    } else if (gameState === "running") {
      updateRun(dt);
    }

    input.dashPressed = false;
    input.downPressed = false;
  }

  function _isDevSurfaceCapturingFocus() {
    const tunerOpen = document.getElementById("object-tuner")
      && !document.getElementById("object-tuner").classList.contains("hidden");
    const studioOpen = _studioState.modalEl?.style.display === "flex";
    return tunerOpen || studioOpen;
  }
  function roundRectPath(x, y, width, height, radius) {
    const r = Math.min(radius, width * 0.5, height * 0.5);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + width - r, y);
    ctx.quadraticCurveTo(x + width, y, x + width, y + r);
    ctx.lineTo(x + width, y + height - r);
    ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
    ctx.lineTo(x + r, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  // Sky gradient cache — quantize altitude into ~64 buckets so we only build
  // a new gradient when the color actually shifts, not every frame.
  let _skyGradient = null;
  let _skyGradientKey = -1;
  let _skyGradientHeight = 0;

  function drawBackground() {
    const altitude = Math.max(0, -cameraY);
    const skyT = clamp(altitude / 3200, 0, 1);
    const bucket = Math.round(skyT * 64);

    if (_skyGradient === null || bucket !== _skyGradientKey || viewportHeight !== _skyGradientHeight) {
      const bucketT = bucket / 64;
      _skyGradient = ctx.createLinearGradient(0, 0, 0, viewportHeight);
      _skyGradient.addColorStop(0, mixHex(WORLD_THEME.skyTopLow, WORLD_THEME.skyTopHigh, bucketT));
      _skyGradient.addColorStop(0.52, mixHex("#17405f", "#0d2238", bucketT));
      _skyGradient.addColorStop(1, mixHex(WORLD_THEME.skyBottomLow, WORLD_THEME.skyBottomHigh, bucketT));
      _skyGradientKey = bucket;
      _skyGradientHeight = viewportHeight;
    }

    ctx.fillStyle = _skyGradient;
    ctx.fillRect(0, 0, viewportWidth, viewportHeight);

    const mistAlpha = 0.1 + (1 - skyT) * 0.08;
    const mist = ctx.createRadialGradient(
      viewportWidth * 0.5,
      viewportHeight * 0.18,
      0,
      viewportWidth * 0.5,
      viewportHeight * 0.18,
      viewportWidth * 0.72,
    );
    mist.addColorStop(0, rgbaHex(WORLD_THEME.mist, mistAlpha));
    mist.addColorStop(1, rgbaHex(WORLD_THEME.mist, 0));
    ctx.fillStyle = mist;
    ctx.fillRect(0, 0, viewportWidth, viewportHeight);

    for (let i = 0; i < 7; i += 1) {
      const bandY = ((cameraY * 0.08 + i * 141) % (viewportHeight + 80)) - 40;
      const bandWidth = viewportWidth * (0.22 + (i % 3) * 0.14);
      const bandX = ((i * 211) % Math.max(viewportWidth, 1)) - bandWidth * 0.18;
      ctx.fillStyle = rgbaHex(WORLD_THEME.mint, 0.08 + (i % 2) * 0.025);
      roundRectPath(bandX, bandY, bandWidth, 10 + (i % 3) * 2, 6);
      ctx.fill();
    }

    for (let i = 0; i < 24; i += 1) {
      const x = ((i * 197) % (viewportWidth + 120)) - 60 + Math.sin(cameraY * 0.0017 + i) * 36;
      let y = ((i * 311 + cameraY * 0.22) % (viewportHeight + 190)) - 95;
      if (y < -95) {
        y += viewportHeight + 190;
      }
      const radius = 18 + ((i * 13) % 16);
      ctx.fillStyle = rgbaHex(WORLD_THEME.aquaSoft, 0.03 + (i % 5) * 0.01);
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function drawZones(offsetX, offsetY) {
    for (const zone of zones) {
      const y = zone.y - cameraY + offsetY;
      if (y > viewportHeight + 140 || y + zone.height < -140) {
        continue;
      }

      if (zone.type === "wind") {
        ctx.fillStyle = rgbaHex(WORLD_THEME.aqua, 0.12);
        ctx.fillRect(zone.x + offsetX, y, zone.width, zone.height);
        ctx.strokeStyle = rgbaHex(WORLD_THEME.aquaSoft, 0.34);
        ctx.lineWidth = 1;
        ctx.strokeRect(zone.x + offsetX + 0.5, y + 0.5, zone.width - 1, zone.height - 1);

        const dirX = Math.sign(zone.fx || 0);
        const dirY = Math.sign(zone.fy || 0);

        // Always-on direction band along the top of the zone — fully
        // opaque arrows the player can read on entry without waiting
        // for the sin-pulse cycle to swing into view. Without this the
        // pulsing arrows below were often near-zero alpha at the
        // moment you crossed the boundary, so you'd feel the force
        // before you knew which way it pushed.
        const bandCount = Math.max(2, Math.floor(zone.width / 36));
        ctx.strokeStyle = rgbaHex(WORLD_THEME.cream, 0.76);
        ctx.lineWidth = 1.6;
        for (let i = 0; i < bandCount; i += 1) {
          const ax = zone.x + offsetX + 18 + i * (zone.width - 36) / Math.max(1, bandCount - 1);
          const ay = y + 10;
          // Small chevron pointing in the (dirX, dirY) direction.
          ctx.beginPath();
          ctx.moveTo(ax - dirX * 4 - dirY * 4, ay - dirY * 4 + dirX * 4);
          ctx.lineTo(ax + dirX * 4, ay + dirY * 4);
          ctx.lineTo(ax - dirX * 4 + dirY * 4, ay - dirY * 4 - dirX * 4);
          ctx.stroke();
        }

        // Pulsing flow particles in the body — preserved from the
        // original look, just relocated below the always-on band.
        const arrowCount = Math.floor(zone.width / 32);
        for (let i = 0; i < arrowCount; i += 1) {
          const ax = zone.x + offsetX + 14 + i * 30;
          const ay = y + zone.height * (0.35 + 0.4 * ((Math.sin(worldTime * 4 + i + zone.phase) + 1) * 0.5));
          ctx.strokeStyle = rgbaHex(WORLD_THEME.aquaSoft, 0.48);
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(ax + dirX * 10, ay + dirY * 10);
          ctx.stroke();
        }
      } else if (zone.type === "lowgrav") {
        ctx.fillStyle = rgbaHex(WORLD_THEME.mintSoft, 0.12);
        ctx.fillRect(zone.x + offsetX, y, zone.width, zone.height);
        ctx.strokeStyle = rgbaHex(WORLD_THEME.mintSoft, 0.28);
        ctx.lineWidth = 1;
        ctx.strokeRect(zone.x + offsetX + 0.5, y + 0.5, zone.width - 1, zone.height - 1);
        for (let i = 0; i < 6; i += 1) {
          const px = zone.x + offsetX + (i + 1) * (zone.width / 7);
          const py = y + zone.height * (0.2 + ((Math.sin(worldTime * 2 + i + zone.phase) + 1) * 0.3));
          ctx.fillStyle = rgbaHex(WORLD_THEME.cream, 0.34);
          ctx.beginPath();
          ctx.arc(px, py, 2.1, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  }

  function drawZiplines(offsetX, offsetY) {
    for (const zipline of ziplines) {
      const y1 = zipline.y1 - cameraY + offsetY;
      const y2 = zipline.y2 - cameraY + offsetY;
      if ((y1 < -60 && y2 < -60) || (y1 > viewportHeight + 60 && y2 > viewportHeight + 60)) {
        continue;
      }

      ctx.strokeStyle = rgbaHex(WORLD_THEME.cream, 0.72);
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(zipline.x1 + offsetX, y1);
      ctx.lineTo(zipline.x2 + offsetX, y2);
      ctx.stroke();

      const pulse = 0.5 + 0.5 * Math.sin(worldTime * 5 + zipline.id);
      const t = pulse;
      const px = lerp(zipline.x1, zipline.x2, t) + offsetX;
      const py = lerp(y1, y2, t);
      ctx.fillStyle = rgbaHex(WORLD_THEME.gold, 0.82);
      ctx.beginPath();
      ctx.arc(px, py, 2.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function drawPlatforms(offsetX, offsetY) {
    for (const platform of platforms) {
      const screenY = platform.y - cameraY + offsetY;
      if (screenY < -42 || screenY > viewportHeight + 74) {
        continue;
      }

      const blink = blinkInfo(platform);
      if (platform.type === "blink" && blink.alpha <= 0.01) {
        continue;
      }

      const x = platform.x - platform.width * 0.5 + offsetX;
      const y = screenY;
      const width = platform.width;
      const height = platform.height;

      let body = WORLD_THEME.mint;
      let edge = WORLD_THEME.mintDeep;
      if (platform.type === "moving") {
        body = WORLD_THEME.aqua;
        edge = WORLD_THEME.aquaDeep;
      } else if (platform.type === "crumbly") {
        body = WORLD_THEME.gold;
        edge = WORLD_THEME.goldDeep;
      } else if (platform.type === "oneway") {
        body = WORLD_THEME.mintSoft;
        edge = WORLD_THEME.mintDeep;
      } else if (platform.type === "blink") {
        body = WORLD_THEME.aquaSoft;
        edge = "#91bfd0";
      }

      // Surface variants override the body palette so an ice path
      // actually reads as ice (icy blue) and a conveyor reads as
      // machinery (banded grey), not as "static platform with a thin
      // overlay". Without this override the type's body color
      // dominates and ice/conveyor look identical to a normal static.
      if (platform.surface === "ice") {
        body = "#bde9ee";
        edge = "#73a8b2";
      } else if (
        platform.surface === "conveyorL"
        || platform.surface === "conveyorR"
      ) {
        body = WORLD_THEME.slate;
        edge = WORLD_THEME.slateDeep;
      }

      if (platform.falling) {
        body = "#80919d";
        edge = "#54626d";
      }

      // globalAlpha is the only state we modify here, and only for blink
      // platforms. Skip save/restore entirely for the common case so we don't
      // pay the round-trip once per visible platform per frame.
      const isBlink = platform.type === "blink";
      if (isBlink) {
        ctx.globalAlpha = blink.alpha;
      }

      roundRectPath(x, y, width, height, 6);
      ctx.fillStyle = body;
      ctx.fill();

      roundRectPath(x, y + height - 3, width, 3, 3);
      ctx.fillStyle = edge;
      ctx.fill();

      if (platform.type === "moving" && !platform.falling) {
        ctx.strokeStyle = rgbaHex(WORLD_THEME.cream, 0.42);
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(x + 10, y + 4.5);
        ctx.lineTo(x + width - 10, y + 4.5);
        ctx.stroke();

        // Motion trail — a faint streak behind the direction of travel
        // so a moving platform reads as "moving" even at a frozen
        // glance. Uses dx (the per-frame horizontal offset from origin)
        // to point the trail correctly. Skip when nearly stationary.
        const dx = platform.dx || 0;
        if (Math.abs(dx) > 1.2) {
          const trailDir = Math.sign(dx);
          const trailLen = clamp(Math.abs(dx) * 0.55, 8, 26);
          const startX = trailDir > 0 ? x : x + width;
          ctx.strokeStyle = rgbaHex(WORLD_THEME.aquaSoft, 0.2);
          ctx.lineWidth = 5;
          ctx.beginPath();
          ctx.moveTo(startX, y + height * 0.5);
          ctx.lineTo(startX - trailDir * trailLen, y + height * 0.5);
          ctx.stroke();
        }
      }

      if (platform.type === "oneway") {
        // Larger / brighter / more frequent arrows so the
        // "you can pass through me" hint reads at any altitude.
        // Previously the arrows were thin white strokes spaced 18 px
        // apart and easily mistaken for a static platform.
        ctx.strokeStyle = rgbaHex(WORLD_THEME.cream, 0.8);
        ctx.lineWidth = 1.6;
        const arrowGap = 14;
        for (let ax = x + 8; ax < x + width - 8; ax += arrowGap) {
          ctx.beginPath();
          ctx.moveTo(ax - 5, y + 9);
          ctx.lineTo(ax, y + 3);
          ctx.lineTo(ax + 5, y + 9);
          ctx.stroke();
        }
      }

      if (platform.surface === "ice") {
        // Sits on the icy-blue body — bright white sheen on the top
        // edge sells the "frozen / slick" read instantly.
        ctx.fillStyle = rgbaHex(WORLD_THEME.cream, 0.55);
        roundRectPath(x + 2, y + 1, width - 4, 3.5, 2);
        ctx.fill();
        // A second, fainter highlight a few pixels down doubles down
        // on the gloss without making the platform look broken.
        ctx.fillStyle = rgbaHex(WORLD_THEME.aquaSoft, 0.24);
        roundRectPath(x + 4, y + 6, width - 8, 1.5, 1);
        ctx.fill();
      } else if (platform.surface === "conveyorL" || platform.surface === "conveyorR") {
        const dir = platform.surface === "conveyorL" ? -1 : 1;
        // Bigger / chunkier chevrons against the grey body + a constant
        // animated x-offset so the user can read direction at a glance
        // even from a distance. Without the offset the chevrons looked
        // static and didn't telegraph "this thing pushes you".
        ctx.strokeStyle = rgbaHex(WORLD_THEME.cream, 0.78);
        ctx.lineWidth = 1.6;
        const scrollPx = (worldTime * 22 * dir) % 14;
        for (let ax = x + 10 + scrollPx; ax < x + width - 6; ax += 14) {
          ctx.beginPath();
          if (dir > 0) {
            ctx.moveTo(ax - 4, y + 10);
            ctx.lineTo(ax + 4, y + 7);
            ctx.lineTo(ax - 4, y + 4);
          } else {
            ctx.moveTo(ax + 4, y + 10);
            ctx.lineTo(ax - 4, y + 7);
            ctx.lineTo(ax + 4, y + 4);
          }
          ctx.stroke();
        }
      }

      if (platform.type === "crumbly" && platform.touched && !platform.falling) {
        const crumbleDelay = getTuning("platforms.crumbleDelaySeconds", CRUMBLE_DELAY_SECONDS);
        const life = clamp(platform.crumbleTimer / Math.max(0.01, crumbleDelay), 0, 1);
        ctx.strokeStyle = rgbaHex(WORLD_THEME.coralDeep, 0.35 + (1 - life) * 0.55);
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(x + width * 0.28, y + 2);
        ctx.lineTo(x + width * 0.44, y + 12);
        ctx.moveTo(x + width * 0.64, y + 2);
        ctx.lineTo(x + width * 0.52, y + 12);
        ctx.stroke();
      }

      if (platform.type === "blink" && blink.warning) {
        ctx.strokeStyle = rgbaHex(WORLD_THEME.cream, 0.76);
        ctx.lineWidth = 1.4;
        roundRectPath(x - 1, y - 1, width + 2, height + 2, 7);
        ctx.stroke();
      }

      if (isBlink) {
        ctx.globalAlpha = 1;
      }
    }
  }
  function drawStickyWalls(offsetX, offsetY) {
    for (const wall of stickyWalls) {
      const y = wall.y - wall.height * 0.5 - cameraY + offsetY;
      if (y > viewportHeight + 80 || y + wall.height < -80) {
        continue;
      }
      const x = wall.x - wall.width * 0.5 + offsetX;

      roundRectPath(x, y, wall.width, wall.height, 4);
      ctx.fillStyle = rgbaHex(WORLD_THEME.aqua, 0.3);
      ctx.fill();
      ctx.strokeStyle = rgbaHex(WORLD_THEME.aquaSoft, 0.54);
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.strokeStyle = rgbaHex(WORLD_THEME.cream, 0.4);
      for (let i = 0; i < wall.height; i += 12) {
        ctx.beginPath();
        ctx.moveTo(x + 2, y + i + 2);
        ctx.lineTo(x + wall.width - 2, y + i + 8);
        ctx.stroke();
      }
    }
  }

  function drawAssists(offsetX, offsetY) {
    for (const assist of assists) {
      const y = assist.y - cameraY + offsetY;
      if (y < -60 || y > viewportHeight + 60) {
        continue;
      }
      const x = assist.x + offsetX;
      const pulse = 0.6 + 0.4 * Math.sin(assist.pulse);

      if (assist.type === "spring") {
        ctx.fillStyle = rgbaHex(WORLD_THEME.gold, 0.96);
        roundRectPath(x - 15, y - 4, 30, 8, 3);
        ctx.fill();
        ctx.strokeStyle = rgbaHex(WORLD_THEME.goldDeep, 0.76);
        ctx.lineWidth = 1.2;
        for (let i = -9; i <= 9; i += 6) {
          ctx.beginPath();
          ctx.moveTo(x + i, y - 5);
          ctx.lineTo(x + i + 3, y + 5);
          ctx.stroke();
        }
      } else if (assist.type === "bounce") {
        const dir = assist.direction || 1;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(dir > 0 ? -0.4 : 0.4);
        roundRectPath(-15, -4, 30, 8, 3);
        ctx.fillStyle = rgbaHex(WORLD_THEME.mint, 0.96);
        ctx.fill();
        ctx.strokeStyle = rgbaHex(WORLD_THEME.mintDeep, 0.78);
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(-8, 0);
        ctx.lineTo(8, 0);
        ctx.stroke();
        ctx.restore();
      } else if (assist.type === "launcher") {
        ctx.fillStyle = rgbaHex("#ffc596", 0.95);
        roundRectPath(x - 16, y - 5, 32, 10, 3);
        ctx.fill();
        ctx.strokeStyle = rgbaHex("#9f6444", 0.8);
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(x - 5, y + 1);
        ctx.lineTo(x, y - 3);
        ctx.lineTo(x + 5, y + 1);
        ctx.stroke();
      }

      if (assist.cooldown <= 0) {
        ctx.strokeStyle = rgbaHex(WORLD_THEME.cream, 0.18 + pulse * 0.2);
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(x, y, 16 + pulse * 2.5, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }

  function drawHazards(offsetX, offsetY) {
    for (const hazard of hazards) {
      if (hazard.kind === "saw") {
        const y = hazard.y - cameraY + offsetY;
        if (y < -60 || y > viewportHeight + 60) {
          continue;
        }
        const x = hazard.x + offsetX;
        const radius = hazard.radius;
        if (hazard.moveAmp > 6) {
          ctx.strokeStyle = rgbaHex(WORLD_THEME.coral, 0.2);
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(hazard.baseX - hazard.moveAmp + offsetX, y);
          ctx.lineTo(hazard.baseX + hazard.moveAmp + offsetX, y);
          ctx.stroke();
        }

        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(worldTime * 2.6);
        ctx.fillStyle = rgbaHex(WORLD_THEME.coral, 0.88);
        for (let i = 0; i < 8; i += 1) {
          ctx.rotate(Math.PI / 4);
          ctx.beginPath();
          ctx.moveTo(radius * 0.7, 0);
          ctx.lineTo(radius + 6, -2.4);
          ctx.lineTo(radius + 6, 2.4);
          ctx.closePath();
          ctx.fill();
        }
        ctx.beginPath();
        ctx.arc(0, 0, radius, 0, Math.PI * 2);
        ctx.fillStyle = WORLD_THEME.coralDeep;
        ctx.fill();
        ctx.restore();
      } else if (hazard.kind === "laser") {
        const y = hazard.y - cameraY + offsetY;
        if (y < -60 || y > viewportHeight + 60) {
          continue;
        }
        const state = laserState(hazard);
        if (state.warning) {
          const pulse = 0.45 + 0.55 * Math.sin(worldTime * 14 + hazard.id);
          ctx.strokeStyle = rgbaHex(WORLD_THEME.gold, 0.24 + pulse * 0.32);
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(hazard.x1 + offsetX, y);
          ctx.lineTo(hazard.x2 + offsetX, y);
          ctx.stroke();
        }
        if (state.active) {
          ctx.strokeStyle = rgbaHex(WORLD_THEME.coral, 0.96);
          ctx.lineWidth = hazard.thickness * 1.8;
          ctx.beginPath();
          ctx.moveTo(hazard.x1 + offsetX, y);
          ctx.lineTo(hazard.x2 + offsetX, y);
          ctx.stroke();

          ctx.strokeStyle = rgbaHex(WORLD_THEME.cream, 0.82);
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(hazard.x1 + offsetX, y);
          ctx.lineTo(hazard.x2 + offsetX, y);
          ctx.stroke();
        }
      } else if (hazard.kind === "firebar") {
        const y = hazard.y - cameraY + offsetY;
        if (y < -100 || y > viewportHeight + 100) {
          continue;
        }
        const x = hazard.x + offsetX;
        const tipX = x + Math.cos(hazard.angle) * hazard.length;
        const tipY = y + Math.sin(hazard.angle) * hazard.length;

        ctx.strokeStyle = rgbaHex("#ff9d76", 0.92);
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(tipX, tipY);
        ctx.stroke();

        ctx.fillStyle = rgbaHex(WORLD_THEME.coral, 0.95);
        const count = Math.floor(hazard.length / 18);
        for (let i = 1; i <= count; i += 1) {
          const t = i / count;
          ctx.beginPath();
          ctx.arc(lerp(x, tipX, t), lerp(y, tipY, t), hazard.thickness * 0.35, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.fillStyle = rgbaHex(WORLD_THEME.cream, 0.9);
        ctx.beginPath();
        ctx.arc(x, y, 5, 0, Math.PI * 2);
        ctx.fill();
      } else if (hazard.kind === "oscSpike") {
        const y = hazard.y - cameraY + offsetY;
        if (y < -80 || y > viewportHeight + 80) {
          continue;
        }
        const x = hazard.x + offsetX;
        roundRectPath(x, y, hazard.width, hazard.height, 2);
        // Crimson base distinguishes spikes from saws (orange-red) and
        // chasers (magenta). The cream spike tips below stay the same.
        ctx.fillStyle = rgbaHex("#c44a55", 0.92);
        ctx.fill();

        ctx.fillStyle = rgbaHex(WORLD_THEME.cream, 0.86);
        const spikeCount = Math.max(3, Math.floor(hazard.width / 10));
        const gap = hazard.width / spikeCount;
        for (let i = 0; i < spikeCount; i += 1) {
          const sx = x + i * gap;
          ctx.beginPath();
          ctx.moveTo(sx, y + hazard.height);
          ctx.lineTo(sx + gap * 0.5, y + hazard.height - 8);
          ctx.lineTo(sx + gap, y + hazard.height);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  }

  function drawEnemies(offsetX, offsetY) {
    for (const enemy of enemies) {
      const y = enemy.y - cameraY + offsetY;
      if (y < -80 || y > viewportHeight + 80) {
        continue;
      }
      const x = enemy.x + offsetX;

      // Per-kind palette — chosen to keep enemies distinguishable when
      // they share a frame with hot hazards (saws, oscSpikes) that also
      // sit in the warm/red half of the wheel. Patroller stays warm-
      // orange (the canonical "ground enemy"); jumper is pink (vertical
      // bouncer); shooter is purple (ranged threat); chaser is magenta
      // so the "smart pursuer" reads instantly as different from
      // saws/spikes even when crossing them on screen.
      if (enemy.kind === "patroller") {
        ctx.fillStyle = "#f09c5a";
      } else if (enemy.kind === "jumper") {
        ctx.fillStyle = WORLD_THEME.rose;
      } else if (enemy.kind === "shooter") {
        ctx.fillStyle = WORLD_THEME.plum;
      } else {
        ctx.fillStyle = "#8f76df";
      }

      ctx.beginPath();
      ctx.arc(x, y, enemy.radius, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = rgbaHex(WORLD_THEME.cream, 0.82);
      ctx.beginPath();
      ctx.arc(x - enemy.radius * 0.2, y - enemy.radius * 0.2, enemy.radius * 0.24, 0, Math.PI * 2);
      ctx.fill();

      // Per-kind silhouette tells: shooter gets a turret stub on top
      // ("ranged threat"), jumper gets a small spring at its base
      // ("vertical bouncer"). The base circle is identical across all
      // four enemy kinds, so even with distinct colors the silhouette
      // gives a second, color-blind-safe channel for "what does this
      // thing do."
      if (enemy.kind === "shooter") {
        // Stubby cannon barrel pointing up; charge ring below scales it
        // when about to fire (existing behavior).
        ctx.fillStyle = rgbaHex(WORLD_THEME.plumDeep, 0.95);
        roundRectPath(
          x - enemy.radius * 0.32,
          y - enemy.radius - enemy.radius * 0.55,
          enemy.radius * 0.64,
          enemy.radius * 0.55,
          1.5,
        );
        ctx.fill();

        const charge = clamp((enemy.chargeTime - enemy.cooldown) / enemy.chargeTime, 0, 1);
        if (charge > 0) {
          ctx.strokeStyle = rgbaHex(WORLD_THEME.cream, 0.3 + charge * 0.42);
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(x, y, enemy.radius + 5 + charge * 5, 0, Math.PI * 2);
          ctx.stroke();
        }
      } else if (enemy.kind === "jumper") {
        // Small spring at the base — coiled zigzag plus a footplate.
        // Hidden mid-air so the spring "compresses out of sight" while
        // jumping (same idiom as the in-game spring assist).
        if (!enemy.airborne) {
          ctx.strokeStyle = rgbaHex(WORLD_THEME.cream, 0.82);
          ctx.lineWidth = 1.4;
          const baseY = y + enemy.radius - 1;
          ctx.beginPath();
          ctx.moveTo(x - enemy.radius * 0.4, baseY);
          ctx.lineTo(x - enemy.radius * 0.15, baseY + 3);
          ctx.lineTo(x + enemy.radius * 0.15, baseY);
          ctx.lineTo(x + enemy.radius * 0.4, baseY + 3);
          ctx.stroke();
          ctx.fillStyle = rgbaHex("#8f546d", 0.85);
          roundRectPath(x - enemy.radius * 0.55, baseY + 3, enemy.radius * 1.1, 1.6, 0.8);
          ctx.fill();
        }
      }
    }
  }

  function drawProjectiles(offsetX, offsetY) {
    for (const projectile of projectiles) {
      const y = projectile.y - cameraY + offsetY;
      if (y < -50 || y > viewportHeight + 50) {
        continue;
      }
      const x = projectile.x + offsetX;
      ctx.fillStyle = rgbaHex(WORLD_THEME.cream, 0.94);
      ctx.beginPath();
      ctx.arc(x, y, projectile.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = rgbaHex(WORLD_THEME.coral, 0.72);
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
  }

  function drawCheckpointMarker(offsetX, offsetY) {
    const marker = checkpointPosition();
    const x = marker.x + offsetX;
    const y = marker.y + player.h * 0.5 - cameraY + offsetY;
    if (y < -80 || y > viewportHeight + 80) {
      return;
    }

    const pulse = 0.5 + 0.5 * Math.sin(worldTime * 5);
    const boost = checkpointPulse > 0 ? checkpointPulse * 8 : 0;

    ctx.strokeStyle = rgbaHex(WORLD_THEME.gold, 0.34 + pulse * 0.3);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, 20 + pulse * 2 + boost, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = rgbaHex(WORLD_THEME.cream, 0.78);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, y - 24);
    ctx.lineTo(x, y - 5);
    ctx.stroke();

    ctx.fillStyle = rgbaHex(WORLD_THEME.gold, 0.94);
    ctx.beginPath();
    ctx.moveTo(x, y - 23);
    ctx.lineTo(x + 13, y - 18);
    ctx.lineTo(x, y - 13);
    ctx.closePath();
    ctx.fill();
  }

  function drawFinishLine(offsetX, offsetY) {
    if (gameState !== "countdown" && gameState !== "running" && gameState !== "finished") {
      return;
    }

    const y = finishLineY() - cameraY + offsetY;
    if (y < -48 || y > viewportHeight + 48) {
      return;
    }

    const pulseClock = worldTime + (CELEBRATION_DURATION_SECONDS - celebrationTimer);
    const pulse = 0.45 + 0.55 * Math.sin(pulseClock * 5.1);
    const stripeWidth = 26;
    const stripeHeight = 10;
    const xOffset = offsetX * 0.08;

    for (let x = -stripeWidth; x < viewportWidth + stripeWidth; x += stripeWidth) {
      const stripeIdx = Math.floor((x + stripeWidth) / stripeWidth);
      const dark = stripeIdx % 2 === 0;
      ctx.fillStyle = dark ? rgbaHex(WORLD_THEME.ink, 0.92) : rgbaHex(WORLD_THEME.cream, 0.92);
      ctx.fillRect(x + xOffset, y - stripeHeight * 0.5, stripeWidth, stripeHeight);
    }

    ctx.strokeStyle = rgbaHex(WORLD_THEME.gold, 0.48 + pulse * 0.32);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, y - stripeHeight * 0.5);
    ctx.lineTo(viewportWidth, y - stripeHeight * 0.5);
    ctx.moveTo(0, y + stripeHeight * 0.5);
    ctx.lineTo(viewportWidth, y + stripeHeight * 0.5);
    ctx.stroke();

    ctx.fillStyle = rgbaHex(WORLD_THEME.aquaSoft, 0.88);
    ctx.fillRect(12 + offsetX * 0.05, y - 34, 4, 34);
    ctx.fillRect(viewportWidth - 16 + offsetX * 0.05, y - 34, 4, 34);

    ctx.fillStyle = rgbaHex(WORLD_THEME.cream, 0.94);
    ctx.font = '700 12px "Gill Sans MT", "Trebuchet MS", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText("FINISH LINE", viewportWidth * 0.5, y - 8);
  }

  function drawStartLine(offsetX, offsetY) {
    if ((gameState !== "countdown" && gameState !== "running") || !Number.isFinite(startLineY)) {
      return;
    }

    const y = startLineY - cameraY + offsetY;
    if (y < -36 || y > viewportHeight + 36) {
      return;
    }

    const lineAlpha = raceTimerStarted ? 0.42 : 0.92;
    const stripeAlpha = raceTimerStarted ? 0.24 : 0.58;

    ctx.fillStyle = rgbaHex(WORLD_THEME.gold, stripeAlpha);
    const stripeWidth = 28;
    const stripeHeight = 6;
    for (let x = -stripeWidth; x < viewportWidth + stripeWidth; x += stripeWidth * 1.4) {
      ctx.fillRect(x + offsetX * 0.08, y - stripeHeight - 2, stripeWidth, stripeHeight);
    }

    ctx.strokeStyle = rgbaHex(WORLD_THEME.cream, lineAlpha);
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(viewportWidth, y);
    ctx.stroke();

    if (!raceTimerStarted) {
      ctx.fillStyle = rgbaHex(WORLD_THEME.cream, 0.92);
      ctx.font = '700 13px "Gill Sans MT", "Trebuchet MS", sans-serif';
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      ctx.fillText("START LINE", viewportWidth * 0.5, y - 8);
    }
  }

  function drawCelebrationOverlay() {
    if (
      !summitBannerVisible &&
      !celebrationActive &&
      fireworksRockets.length === 0 &&
      fireworksParticles.length === 0 &&
      fireworksFlashes.length === 0
    ) {
      return;
    }

    ctx.save();
    ctx.globalCompositeOperation = "lighter";

    for (const flash of fireworksFlashes) {
      const lifeT = clamp(flash.life / Math.max(0.001, flash.maxLife), 0, 1);
      const radius = flash.radius * (1 + (1 - lifeT) * 0.45);
      const grad = ctx.createRadialGradient(flash.x, flash.y, 0, flash.x, flash.y, radius);
      grad.addColorStop(0, rgbaHex(WORLD_THEME.cream, 0.32 * lifeT));
      grad.addColorStop(1, rgbaHex(WORLD_THEME.cream, 0));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(flash.x, flash.y, radius, 0, Math.PI * 2);
      ctx.fill();
    }

    for (const rocket of fireworksRockets) {
      for (const trail of rocket.trail) {
        const lifeT = clamp(trail.life / Math.max(0.001, trail.maxLife), 0, 1);
        ctx.fillStyle = rgbaHex(WORLD_THEME.cream, 0.3 * lifeT);
        ctx.beginPath();
        ctx.arc(trail.x, trail.y, 1.3 + lifeT, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = rocket.color;
      ctx.beginPath();
      ctx.arc(rocket.x, rocket.y, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }

    for (const particle of fireworksParticles) {
      const lifeT = clamp(particle.life / Math.max(0.001, particle.maxLife), 0, 1);
      ctx.fillStyle = `${particle.color}${Math.round(clamp(lifeT, 0, 1) * 255).toString(16).padStart(2, "0")}`;
      ctx.beginPath();
      ctx.arc(particle.x, particle.y, particle.size * (0.75 + lifeT * 0.35), 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();

    if (summitBannerVisible) {
      const pulse = 0.55 + 0.45 * Math.sin(performance.now() * 0.009);
      const bannerSize = Math.round(clamp(viewportWidth * 0.033, 20, 40));
      const statsSize = Math.round(clamp(viewportWidth * 0.0155, 12, 21));
      const hintSize = Math.round(clamp(viewportWidth * 0.0125, 10, 16));
      const centerX = viewportWidth * 0.5;
      const headingY = viewportHeight * 0.13;
      const statsY = headingY + bannerSize + 8;

      ctx.fillStyle = rgbaHex(WORLD_THEME.cream, 0.64 + pulse * 0.24);
      ctx.font = `700 ${bannerSize}px "Gill Sans MT", "Trebuchet MS", sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.fillText("SUMMIT COMPLETE!", centerX, headingY);

      ctx.fillStyle = rgbaHex(WORLD_THEME.aquaSoft, 0.95);
      ctx.font = `600 ${statsSize}px "Gill Sans MT", "Trebuchet MS", sans-serif`;
      const statsMaxWidth = viewportWidth * 0.86;
      const statsLines = wrappedTextLines(summitBannerStats, statsMaxWidth).slice(0, 3);
      for (let i = 0; i < statsLines.length; i += 1) {
        ctx.fillText(statsLines[i], centerX, statsY + i * (statsSize + 3));
      }

      const hintY = statsY + statsLines.length * (statsSize + 3) + 6;
      ctx.fillStyle = rgbaHex(WORLD_THEME.cream, 0.9);
      ctx.font = `600 ${hintSize}px "Gill Sans MT", "Trebuchet MS", sans-serif`;
      ctx.fillText("Press Enter/Space to restart or M for menu", centerX, hintY);
    }
  }

  function drawCountdownBarrier(offsetX, offsetY) {
    if (gameState !== "countdown") {
      return;
    }

    const barrierWorldY = countdownLockY - player.h * 0.5;
    const y = barrierWorldY - cameraY + offsetY;
    if (y < -24 || y > viewportHeight + 24) {
      return;
    }

    const stripeHeight = 8;
    ctx.fillStyle = rgbaHex(WORLD_THEME.gold, 0.24);
    ctx.fillRect(offsetX * 0.1, y - stripeHeight * 0.5, viewportWidth, stripeHeight);
    ctx.strokeStyle = rgbaHex(WORLD_THEME.cream, 0.82);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(viewportWidth, y);
    ctx.stroke();
  }

  function drawPlayer(offsetX, offsetY) {
    if (player.invuln > 0 && Math.floor(player.invuln * 24) % 2 === 0) {
      return;
    }

    const stretch = clamp(Math.abs(player.vy) / 820, 0, 0.3);
    const squash = player.landSquash;
    const scaleX = 1 + squash * 0.2 - stretch * 0.16;
    const scaleY = 1 - squash * 0.24 + stretch * 0.22;

    const x = player.x + offsetX;
    const y = player.y - cameraY + offsetY;

    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scaleX, scaleY);

    const characterBaseColor = normalizeCharacterColor(playerProfile.accountTier, playerProfile.character.color);
    let playerColor = characterBaseColor;
    if (player.dashTimer > 0) {
      playerColor = WORLD_THEME.cream;
    } else if (player.groundPound) {
      playerColor = WORLD_THEME.gold;
    } else if (player.ziplineId !== null) {
      playerColor = WORLD_THEME.aquaSoft;
    }

    roundRectPath(-player.w * 0.5, -player.h * 0.5, player.w, player.h, 9);
    ctx.fillStyle = playerColor;
    ctx.fill();

    roundRectPath(-player.w * 0.5, player.h * 0.16, player.w, player.h * 0.34, 6);
    ctx.fillStyle = darkenHex(characterBaseColor, 0.72);
    ctx.fill();

    const eyeOffset = player.facing > 0 ? 5.5 : -5.5;
    ctx.fillStyle = WORLD_THEME.ink;
    ctx.beginPath();
    ctx.arc(eyeOffset - 4.2, -6, 2.2, 0, Math.PI * 2);
    ctx.arc(eyeOffset + 4.2, -6, 2.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  function draw() {
    // Skip the RNG calls when there's no shake to apply — `cameraShake` is
    // zero almost the entire run, so two Math.random()s per frame are pure waste.
    // When the 'Reduce motion' setting is on we also force shake to zero;
    // the underlying cameraShake state still updates so other code (timers,
    // hitstop) keeps working unchanged.
    const effectiveShake = _playerSettings.reduceMotion ? 0 : cameraShake;
    const shakeX = effectiveShake > 0 ? (Math.random() - 0.5) * effectiveShake : 0;
    const shakeY = effectiveShake > 0 ? (Math.random() - 0.5) * effectiveShake : 0;

    // Paint letterbox bars black before applying the world transform.
    // The world fills (0,0)-(viewportWidth,viewportHeight) in world coords, but
    // when the browser window is wider than WORLD_WIDTH the offset region on
    // either side would otherwise show stale pixels.
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.restore();

    drawBackground();
    drawZones(shakeX, shakeY);
    drawZiplines(shakeX, shakeY);
    drawPlatforms(shakeX, shakeY);
    drawStickyWalls(shakeX, shakeY);
    drawAssists(shakeX, shakeY);
    drawHazards(shakeX, shakeY);
    drawEnemies(shakeX, shakeY);
    drawProjectiles(shakeX, shakeY);
    drawFinishLine(shakeX, shakeY);
    drawStartLine(shakeX, shakeY);
    drawCheckpointMarker(shakeX, shakeY);
    drawCountdownBarrier(shakeX, shakeY);
    drawPlayer(shakeX, shakeY);
    drawCelebrationOverlay();
    drawInspectorOverlay();
    drawEditorOverlay();
  }

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    _displayWidth = window.innerWidth;
    _displayHeight = window.innerHeight;

    // Fit world width into the display: scale down on narrow windows, but
    // never scale up past 1.0 (wider windows just get black bars on the
    // sides, keeping the playfield a constant pixel size for fairness).
    _renderScale = Math.min(1, _displayWidth / WORLD_WIDTH);
    const renderedWorldPx = WORLD_WIDTH * _renderScale;
    _renderOffsetX = Math.max(0, (_displayWidth - renderedWorldPx) * 0.5);

    // World units are locked horizontally; vertical world units expand on
    // narrow windows (so the player can still see ahead) and equal display
    // pixels on wide windows (no scaling applied).
    viewportWidth = WORLD_WIDTH;
    viewportHeight = _displayHeight / _renderScale;

    canvas.width = Math.floor(_displayWidth * dpr);
    canvas.height = Math.floor(_displayHeight * dpr);
    canvas.style.width = `${_displayWidth}px`;
    canvas.style.height = `${_displayHeight}px`;
    ctx.setTransform(
      dpr * _renderScale,
      0,
      0,
      dpr * _renderScale,
      _renderOffsetX * dpr,
      0,
    );

    player.x = clamp(player.x, player.w * 0.5 + 6, viewportWidth - player.w * 0.5 - 6);
    ensureGenerated();
  }

  function gameLoop(now) {
    const frameDt = Math.min(0.05, (now - lastFrameTime) / 1000);
    lastFrameTime = now;
    updateCelebration(frameDt);
    _tickFpsCounter(now);
    // Camera shake decays every frame regardless of game state.
    // updateCountdown / updateRun also decay it during their respective
    // phases, but neither runs when gameState='finished' (post-run
    // screen up after summit). Without this unconditional bleed-off,
    // the +10 shake added by startSummitCelebration would sit at full
    // value forever and the entire screen would jitter ±5px per frame
    // for the duration of the post-run screen. Same constant (26/sec)
    // as the in-run decay so the visual feel is unchanged mid-game.
    if (cameraShake > 0) {
      cameraShake = Math.max(0, cameraShake - frameDt * 26);
    }

    if (hitstopTimer > 0) {
      hitstopTimer = Math.max(0, hitstopTimer - frameDt);
      accumulator = 0;
      draw();
      requestAnimationFrame(gameLoop);
      return;
    }

    accumulator += frameDt;
    while (accumulator >= FIXED_STEP) {
      update(FIXED_STEP);
      accumulator -= FIXED_STEP;
    }

    draw();
    requestAnimationFrame(gameLoop);
  }
  function isLeftKey(code) {
    return code === "ArrowLeft" || code === "KeyA";
  }

  function isRightKey(code) {
    return code === "ArrowRight" || code === "KeyD";
  }

  function isDownKey(code) {
    return code === "ArrowDown" || code === "KeyS";
  }

  function isJumpKey(code) {
    return code === "ArrowUp" || code === "KeyW" || code === "Space";
  }

  function isDashKey(code) {
    return code === "ShiftLeft" || code === "ShiftRight" || code === "KeyJ";
  }

  // True when the event target is an element that legitimately wants
  // keyboard input (login/register forms, admin panels, etc.).  Without
  // this guard the game's window-level handler swallows every WASD /
  // Space / Enter / Shift / J keystroke before it reaches the field.
  function isTypingInFormField(target) {
    if (!target) return false;
    const tag = target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    if (target.isContentEditable) return true;
    return false;
  }

  // Defence-in-depth: while the dashboard overlay is open, game keys
  // should stay dormant even if focus briefly leaves the input (e.g.
  // user tabs to a button inside the dashboard).
  function isDashboardOpen() {
    const dash = document.querySelector(".sky-sprint-dashboard");
    return !!(dash && dash.classList.contains("is-open"));
  }

  function onKeyDown(event) {
    // Always allow form fields to swallow keystrokes (login email, etc.).
    if (isTypingInFormField(event.target)) {
      return;
    }
    const { code } = event;

    // Edit mode is sticky and intercepts Esc / Delete / arrows BEFORE
    // the menu toggle and the gameplay handlers. Esc exits edit mode
    // (or cancels active placement). Delete / Backspace removes the
    // selected entity. Arrow keys nudge by 1px (10px with Shift).
    if (_editModeActive) {
      if (code === "Escape") {
        event.preventDefault();
        if (_editorPlacement) {
          _editorPlacement = null;
          if (_editorPaletteEl) {
            const hint = _editorPaletteEl.querySelector("#editor-placement-hint");
            if (hint) hint.style.display = "none";
          }
          canvas.style.cursor = "crosshair";
          showDevToast("✏ Placement cancelled");
        } else {
          devExitEditMode();
        }
        return;
      }
      if ((code === "Delete" || code === "Backspace") && _editorSelected) {
        event.preventDefault();
        _removeEntityFromWorld(_editorSelected.kind, _editorSelected.entity);
        _editorSelected = null;
        _hideInspector();
        return;
      }
      // Camera pan with WASD (always — even with an entity selected,
      // arrow keys nudge the entity, WASD pans the view).
      // Shift = bigger jump for fast traversal (~half a viewport height).
      const panStep = event.shiftKey ? Math.max(120, viewportHeight * 0.5) : 24;
      if (code === "KeyW") {
        event.preventDefault();
        cameraY -= panStep;
        _clampEditorCamera();
        _refreshEditorBadgeAltitude();
        return;
      }
      if (code === "KeyS") {
        event.preventDefault();
        cameraY += panStep;
        _clampEditorCamera();
        _refreshEditorBadgeAltitude();
        return;
      }
      // PageUp / PageDown / Home / End for power users.
      if (code === "PageUp") {
        event.preventDefault();
        cameraY -= viewportHeight * 0.85;
        _clampEditorCamera();
        _refreshEditorBadgeAltitude();
        return;
      }
      if (code === "PageDown") {
        event.preventDefault();
        cameraY += viewportHeight * 0.85;
        _clampEditorCamera();
        _refreshEditorBadgeAltitude();
        return;
      }
      if (code === "Home") {
        event.preventDefault();
        cameraY = 134 - viewportHeight * 0.62;
        _clampEditorCamera();
        _refreshEditorBadgeAltitude();
        return;
      }
      if (code === "End") {
        event.preventDefault();
        cameraY = finishLineY() - viewportHeight * 0.25;
        _clampEditorCamera();
        _refreshEditorBadgeAltitude();
        return;
      }
      const nudge = event.shiftKey ? 10 : 1;
      const e = _editorSelected?.entity;
      if (e) {
        if (code === "ArrowLeft") {
          event.preventDefault();
          if (_editorSelected.kind === "zipline") { e.x1 -= nudge; e.x2 -= nudge; }
          else { e.x -= nudge; if ("originX" in e) e.originX = e.x; if ("baseX" in e) e.baseX = e.x; }
          _refreshInspectorXY(e);
          return;
        }
        if (code === "ArrowRight") {
          event.preventDefault();
          if (_editorSelected.kind === "zipline") { e.x1 += nudge; e.x2 += nudge; }
          else { e.x += nudge; if ("originX" in e) e.originX = e.x; if ("baseX" in e) e.baseX = e.x; }
          _refreshInspectorXY(e);
          return;
        }
        if (code === "ArrowUp") {
          event.preventDefault();
          if (_editorSelected.kind === "zipline") { e.y1 -= nudge; e.y2 -= nudge; }
          else { e.y -= nudge; if ("originY" in e) e.originY = e.y; }
          _refreshInspectorXY(e);
          return;
        }
        if (code === "ArrowDown") {
          event.preventDefault();
          if (_editorSelected.kind === "zipline") { e.y1 += nudge; e.y2 += nudge; }
          else { e.y += nudge; if ("originY" in e) e.originY = e.y; }
          _refreshInspectorXY(e);
          return;
        }
      }
      // While in edit mode the rest of the keymap (WASD, jump, etc.)
      // is suppressed so the player can't accidentally drive themselves
      // off-screen while editing.
      return;
    }

    // 'E' enters edit mode (dev-mode only; outside edit mode, since the
    // block above handles it while active).
    if (playerProfile.developerMode && code === "KeyE" && !isTypingInFormField(event.target)) {
      event.preventDefault();
      devEnterEditMode();
      return;
    }

    // Esc / M — unified menu toggle. Handled BEFORE the dashboard-open
    // early-return below so the same key that opens the menu also closes
    // it. Earlier we had this fight with a separate document-level
    // listener inside _ensureDashboard which closed the menu, and then
    // the window-level handler here re-opened it on the same keypress.
    // That listener is now removed; this is the single source of truth.
    if (code === "Escape" || code === "KeyM") {
      event.preventDefault();
      if (isDashboardOpen()) {
        ecosystem?.closeDashboard?.();
      } else {
        ecosystem?.openDashboard?.();
      }
      return;
    }

    // Other keys are gated when the dashboard is open so WASD / Space /
    // etc. don't drive the player while the menu is up.
    if (isDashboardOpen()) {
      return;
    }

    // Dev-mode level-locking workflow: reroll layouts (F7), capture the
    // current world to JSON (F8), and re-hydrate from JSON (F9). All three
    // are also wired to clickable buttons in #dev-toolbar so the admin
    // doesn't need to memorise the keystrokes — keys are accelerators only.
    if (playerProfile.developerMode && code === "F7") {
      event.preventDefault();
      devRerollLayout();
      return;
    }
    if (playerProfile.developerMode && code === "F8") {
      event.preventDefault();
      devCaptureSnapshot();
      return;
    }
    if (playerProfile.developerMode && code === "F9") {
      event.preventDefault();
      devReloadSnapshot();
      return;
    }

    // KeyM previously meant 'open lobby (post-run only)'; it now opens
    // the dashboard via the unified Esc/M handler above. Keep this
    // historical no-op block as a comment so anyone reading the diff
    // notices the change.

    if (isLeftKey(code) || isRightKey(code) || isDownKey(code) || isJumpKey(code) || isDashKey(code)) {
      event.preventDefault();
    }

    if ((gameState === "ready" || gameState === "finished") && (code === "Enter" || code === "Space")) {
      // Don't intercept Enter/Space when focus is on a real button —
      // the home-screen tiles (Practice, Character, Settings) need
      // the key to fire their own click instead of always starting a
      // run. The Play tile and Run Again button are real <button>s
      // too, so they still work via this fallthrough.
      const focused = document.activeElement;
      const focusedIsButton = focused
        && focused !== document.body
        && focused.tagName === "BUTTON"
        && !focused.disabled;
      if (focusedIsButton) {
        return;
      }
      event.preventDefault();
      startRun();
      return;
    }

    if (isLeftKey(code)) {
      input.left = true;
      return;
    }

    if (isRightKey(code)) {
      input.right = true;
      return;
    }

    if (isDownKey(code)) {
      if (!input.down) {
        input.downPressed = true;
      }
      input.down = true;
      return;
    }

    if (isDashKey(code)) {
      input.dashPressed = true;
      return;
    }

    if (isJumpKey(code)) {
      if (!input.jumpHeld) {
        input.jumpPressed = true;
      }
      input.jumpHeld = true;
    }
  }

  function onKeyUp(event) {
    if (isTypingInFormField(event.target) || isDashboardOpen()) {
      return;
    }
    const { code } = event;

    if (isLeftKey(code)) {
      input.left = false;
      return;
    }

    if (isRightKey(code)) {
      input.right = false;
      return;
    }

    if (isDownKey(code)) {
      input.down = false;
      return;
    }

    if (isJumpKey(code)) {
      input.jumpHeld = false;
      input.jumpReleased = true;
    }
  }

  function onBlur() {
    clearInput();
  }

  function onAccountTierChange() {
    playerProfile.accountTier = normalizeAccountTier(accountTierEl?.value);
    playerProfile.character.color = normalizeCharacterColor(playerProfile.accountTier, playerProfile.character.color);
    savePlayerProfile();
    refreshLobbyUi();
  }

  function onCharacterColorChange(value) {
    // Grid swatches pass the colour explicitly; the legacy <select>
    // path falls back to reading .value off the element.
    const raw =
      typeof value === "string"
        ? value
        : characterColorEl?.dataset?.value ?? characterColorEl?.value;
    playerProfile.character.color = normalizeCharacterColor(
      playerProfile.accountTier,
      raw,
    );
    savePlayerProfile();
    refreshLobbyUi();
  }

  function onDeveloperModeChange() {
    playerProfile.developerMode = Boolean(developerModeEl?.checked);
    savePlayerProfile();
    refreshLobbyUi();
    _dispatchDevModeChanged();
  }

  function onBeforeUnload() {
    abandonActiveRun("window_unload");
  }

  // ──────────────────────────────────────────────────────────────────────
  // Home-screen idle character renderer
  // ──────────────────────────────────────────────────────────────────────
  // Standalone canvas (not the main game canvas) inside the lobby panel.
  // Runs only while the overlay is showing the lobby; the rAF loop self-
  // suspends when the canvas isn't visible to keep idle CPU near zero.
  const homeCharacterCanvasEl = document.getElementById("home-character-canvas");
  const homeCharacterCtx = homeCharacterCanvasEl?.getContext?.("2d") ?? null;
  let _homeCharacterRafId = null;
  let _homeCharacterDpr = 0;

  function _isHomeScreenVisible() {
    return Boolean(
      overlayEl
      && !overlayEl.classList.contains("hidden")
      && overlayEl.classList.contains("overlay-show-lobby")
    );
  }

  function _resizeHomeCharacterCanvas() {
    if (!homeCharacterCanvasEl) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssRect = homeCharacterCanvasEl.getBoundingClientRect();
    const cssW = Math.max(120, Math.round(cssRect.width || 280));
    const cssH = Math.max(120, Math.round(cssRect.height || 280));
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (
      homeCharacterCanvasEl.width !== targetW
      || homeCharacterCanvasEl.height !== targetH
      || _homeCharacterDpr !== dpr
    ) {
      homeCharacterCanvasEl.width = targetW;
      homeCharacterCanvasEl.height = targetH;
      _homeCharacterDpr = dpr;
    }
  }

  function _drawHomeCharacterFrame(timestampMs) {
    if (!homeCharacterCtx || !homeCharacterCanvasEl) return;
    _resizeHomeCharacterCanvas();
    const dpr = _homeCharacterDpr || 1;
    const w = homeCharacterCanvasEl.width;
    const h = homeCharacterCanvasEl.height;
    const c = homeCharacterCtx;

    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, w, h);

    // Idle motion: gentle vertical bob + subtle breathing squash, all
    // derived from a single time value so the motion stays coherent.
    const t = timestampMs / 1000;
    const bob = Math.sin(t * 1.6) * 6;            // ±6 px bob (CSS px)
    const breathe = Math.sin(t * 1.6 + Math.PI / 2) * 0.05; // ±5%

    // Match the in-game character proportions so what you see here is
    // what you'll play with. The body is roughly 36×52 in world units;
    // we scale that up by ~3.4× to fill the hero canvas tastefully.
    const charScale = 3.4;
    const bodyW = 36 * charScale;
    const bodyH = 52 * charScale;
    const cx = (w / 2) / dpr;
    const cy = (h / 2) / dpr + bob * 0.5;

    c.scale(dpr, dpr);
    c.translate(cx, cy);
    c.scale(1 - breathe, 1 + breathe);

    const characterBaseColor = normalizeCharacterColor(
      playerProfile.accountTier,
      playerProfile.character.color,
    );

    // Soft drop shadow on the floor so the bob reads as motion.
    c.save();
    c.translate(0, bodyH * 0.55);
    const shadowAlpha = 0.18 + Math.sin(t * 1.6) * 0.04;
    c.fillStyle = `rgba(7, 32, 58, ${shadowAlpha.toFixed(3)})`;
    c.beginPath();
    c.ellipse(0, 0, bodyW * (0.55 - bob * 0.01), 8, 0, 0, Math.PI * 2);
    c.fill();
    c.restore();

    // Body — same rounded-rect + dark "pants" pair as drawPlayer().
    _homeRoundRect(c, -bodyW * 0.5, -bodyH * 0.5, bodyW, bodyH, 9 * charScale);
    c.fillStyle = characterBaseColor;
    c.fill();

    _homeRoundRect(c, -bodyW * 0.5, bodyH * 0.16, bodyW, bodyH * 0.34, 6 * charScale);
    c.fillStyle = darkenHex(characterBaseColor, 0.72);
    c.fill();

    // Eyes — slow blink every ~3.6s. Two pupils with a faint sclera
    // halo so they read at the larger size.
    const blinkPhase = (t % 3.6);
    const isBlinking = blinkPhase > 3.45;
    const eyeOffset = 5.5 * charScale;
    const eyeY = -6 * charScale;
    const pupilR = 2.2 * charScale;
    const haloR = 3.2 * charScale;

    c.fillStyle = "rgba(255,255,255,0.85)";
    c.beginPath();
    c.arc(-eyeOffset, eyeY, haloR, 0, Math.PI * 2);
    c.arc(eyeOffset, eyeY, haloR, 0, Math.PI * 2);
    c.fill();

    if (!isBlinking) {
      c.fillStyle = "#20344d";
      c.beginPath();
      c.arc(-eyeOffset, eyeY, pupilR, 0, Math.PI * 2);
      c.arc(eyeOffset, eyeY, pupilR, 0, Math.PI * 2);
      c.fill();
    } else {
      c.strokeStyle = "#20344d";
      c.lineWidth = 1.6 * charScale * 0.5;
      c.beginPath();
      c.moveTo(-eyeOffset - pupilR, eyeY);
      c.lineTo(-eyeOffset + pupilR, eyeY);
      c.moveTo(eyeOffset - pupilR, eyeY);
      c.lineTo(eyeOffset + pupilR, eyeY);
      c.stroke();
    }

    c.setTransform(1, 0, 0, 1, 0, 0);
  }

  function _homeRoundRect(c, x, y, width, height, radius) {
    const r = Math.min(radius, width * 0.5, height * 0.5);
    c.beginPath();
    c.moveTo(x + r, y);
    c.lineTo(x + width - r, y);
    c.quadraticCurveTo(x + width, y, x + width, y + r);
    c.lineTo(x + width, y + height - r);
    c.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
    c.lineTo(x + r, y + height);
    c.quadraticCurveTo(x, y + height, x, y + height - r);
    c.lineTo(x, y + r);
    c.quadraticCurveTo(x, y, x + r, y);
    c.closePath();
  }

  function _homeCharacterTick(timestampMs) {
    if (!_isHomeScreenVisible()) {
      _homeCharacterRafId = null;
      return;
    }
    _drawHomeCharacterFrame(timestampMs);
    _homeCharacterRafId = window.requestAnimationFrame(_homeCharacterTick);
  }

  function _ensureHomeCharacterLoop() {
    if (!homeCharacterCtx) return;
    if (_homeCharacterRafId !== null) return;
    if (!_isHomeScreenVisible()) return;
    _homeCharacterRafId = window.requestAnimationFrame(_homeCharacterTick);
  }

  // Overlay primary button — Start Run normally, or replay the test if
  // we're in the post-test screen. Test play stays sticky until the
  // user explicitly leaves (Menu → Admin tab → close, or page reload).
  overlayButtonEl.addEventListener("click", () => {
    if (_testPlayActive && _testPlayMeta) {
      devTestPlaySnapshot(_testPlayMeta.snapshot, _testPlayMeta.levelName);
    } else {
      startRun();
    }
  });
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", onBlur);
  window.addEventListener("beforeunload", onBeforeUnload);
  window.addEventListener("resize", resize);
  accountTierEl?.addEventListener("change", onAccountTierChange);
  // Two listeners cover both UI shapes: the legacy <select>'s
  // 'change' event and the new swatch grid's delegated 'click'.
  // refreshCharacterColorOptions decides which markup is in play.
  characterColorEl?.addEventListener("change", () => onCharacterColorChange());
  characterColorEl?.addEventListener("click", (event) => {
    const swatch = event.target?.closest?.(".character-color-swatch");
    if (!swatch) return;
    const color = swatch.getAttribute("data-color");
    if (color) onCharacterColorChange(color);
  });
  developerModeEl?.addEventListener("change", onDeveloperModeChange);

  // Home-screen secondary actions: 'Customize character' toggles the
  // collapsed character/account form, 'Controls reference' opens the
  // <details> control list. Buttons rather than <a> links so they're
  // keyboard-accessible without a hash navigation side-effect.
  lobbyCustomizeBtn?.addEventListener("click", () => {
    if (!lobbyConfigEl) return;
    const isHidden = lobbyConfigEl.hasAttribute("hidden");
    if (isHidden) {
      lobbyConfigEl.removeAttribute("hidden");
      lobbyCustomizeBtn.textContent = "Hide customize";
    } else {
      lobbyConfigEl.setAttribute("hidden", "");
      lobbyCustomizeBtn.textContent = "Customize character";
    }
  });

  // Home-screen 4-tile menu (Play / Practice / Character / Settings).
  // Play/Character/Settings dispatch into existing flows so we don't
  // duplicate handler logic; Practice is a stub until the mode lands.
  const homeTilePlayEl = document.getElementById("home-tile-play");
  const homeTilePracticeEl = document.getElementById("home-tile-practice");
  const homeTileCharacterEl = document.getElementById("home-tile-character");
  const homeTileSettingsEl = document.getElementById("home-tile-settings");

  homeTilePlayEl?.addEventListener("click", () => {
    overlayButtonEl?.click();
  });

  homeTilePracticeEl?.addEventListener("click", () => {
    showDevToast?.("Practice mode is coming soon");
  });

  homeTileCharacterEl?.addEventListener("click", () => {
    // Re-uses the existing 'Customize character' toggle so the same
    // form (account/name/color/dev) is the single source of truth.
    // If the form is already open, clicking again folds it back up.
    // No scrollIntoView — on wide viewports the form is positioned
    // beside the panel as a popover, so scrolling would yank the
    // user away from the home screen instead of revealing the form.
    lobbyCustomizeBtn?.click();
  });

  // Close button on the Customize side popover. Just delegates to the
  // existing customize toggle so all paths in/out of the form share
  // the same hidden-attribute + button-label dance.
  const lobbyConfigCloseEl = document.getElementById("lobby-config-close");
  lobbyConfigCloseEl?.addEventListener("click", () => {
    if (lobbyConfigEl && !lobbyConfigEl.hasAttribute("hidden")) {
      lobbyCustomizeBtn?.click();
    }
  });

  homeTileSettingsEl?.addEventListener("click", () => {
    // Settings is the broader control center now. Sign-in still lives
    // inside the dashboard, but the tile should land on the settings
    // view first so the label matches the destination.
    if (ecosystem?.openDashboard) {
      ecosystem.openDashboard("settings");
    } else {
      lobbyCustomizeBtn?.click();
    }
  });
  lobbyControlsToggleBtn?.addEventListener("click", () => {
    if (!lobbyControlsEl) return;
    const open = !lobbyControlsEl.open;
    lobbyControlsEl.open = open;
    lobbyControlsToggleBtn.setAttribute(
      "aria-expanded",
      open ? "true" : "false",
    );
    lobbyControlsToggleBtn.textContent = open
      ? "Controls reference ▴"
      : "Controls reference ▾";
  });

  // Post-run actions.
  //   Main Menu       — drops the player back at the home screen (the
  //                     idle-character + 4-tile lobby) so they can pick
  //                     a different action without first hitting Run Again.
  //   Level Selector  — stub; the level-selector flow doesn't exist yet
  //                     (would deepen alongside Practice mode + community
  //                     levels). Surfaces a friendly toast for now.
  postrunMainMenuBtn?.addEventListener("click", () => {
    openMainMenu();
  });
  postrunLevelSelectorBtn?.addEventListener("click", () => {
    showDevToast("🗂 Level selector is coming soon");
  });

  document.addEventListener("click", (event) => {
    if (event.target?.matches?.("#ecosystem-panel [data-mode]")) {
      setTimeout(refreshLobbyUi, 0);
    }
  });

  configureRunRandom(runModeCode);
  ensureObjectTuner();
  refreshLobbyUi();
  _refreshFpsCounterVisibility();
  // Notify the dashboard that dev mode state is now known so it can
  // show / hide the Dev tab. sky-sprint-api.js loads before game.js
  // so the API client's _refreshDashboardRoleClasses() at boot saw
  // SkySprintDev as undefined; this nudge re-runs that check now that
  // the global is set.
  _dispatchDevModeChanged();
  resize();
  resetWorld();
  openMainMenu();
  hideCountdown();
  // The approved first impression for this refresh is the redesigned
  // lobby itself, not the separate welcome-tour overlay. Keep the
  // replay hook available from settings/dev tools, but do not auto-open
  // onboarding on first visit.
  requestAnimationFrame(gameLoop);
})();
