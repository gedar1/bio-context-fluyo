// @ts-nocheck
/* Fluyo Context — Force-directed relationship graph viewer */
(function () {
  "use strict";

  const graph = window.__GRAPH__;
  if (!graph) return;

  const cv = document.getElementById("cv");
  const ctx = cv.getContext("2d");
  const tooltip = document.getElementById("tooltip");
  let activeMode = "architecture";

  let viewX = 0,
    viewY = 0,
    zoom = 1;
  let dragging = false,
    dragStart = { x: 0, y: 0 },
    viewStart = { x: 0, y: 0 };
  let hoveredNode = null,
    selectedNode = null;
  let nodes = [],
    edges = [];

  const NODE_COLORS = {
    react_components: "#89b4fa",
    react_hooks: "#a6e3a1",
    angular_components: "#cba6f7",
    angular_services: "#94e2d5",
    node_controllers: "#fab387",
    node_routes: "#f9e2af",
    biocore_cells: "#f9e2af",
    biocore_profiles: "#f5c2e7",
    biocore_components: "#f5c2e7",
    biocore_application_components: "#fab387",
    biocore_cortex: "#f5c2e7",
    biocore_orchestrator: "#cba6f7",
    biocore_organism: "#94e2d5",
    biocore_cell: "#89dceb",
    biocore_atom: "#a6e3a1",
    biocore_domain: "#74c7ec",
    node_molecule: "#fab387",
    node_module: "#89b4fa",
    node_service: "#94e2d5",
    node_middleware: "#cba6f7",
    infrastructure: "#f38ba8",
    module: "#6c7086",
  };
  const DEFAULT_COLOR = "#6c7086";

  const EDGE_COLORS = {
    uses: "#a6e3a1", // Verde brillante - React hooks
    renders: "#89dceb", // Cyan - Component rendering
    injects: "#cba6f7", // Morado - Dependency injection
    implements: "#fab387", // Naranja - Interface implementation
    extends: "#f5c2e7", // Rosa - Class inheritance
    calls: "#f9e2af", // Amarillo - Direct function calls
    configures: "#fab387", // Naranja suave - Configuration
    imports: "#6c7086", // Gris medio - Generic imports
    declares: "#89dceb",
    mounts: "#f5c2e7",
  };

  const NODE_R = 24;
  var degreeMap = {};
  var baseNodes = [];
  var spreadFactor = 1.0;
  var repulsionFactor = 1.0;
  var animationFrame = null;
  var animationState = null;
  var animationRunning = false;
  var animationIteration = 0;
  var activePointers = new Map();
  var pointerStart = null;
  var pointerTargetNode = null;
  var pointerMoved = false;
  var pinchStartDistance = 0;
  var pinchStartZoom = 1;
  var pinchStartCenter = { x: 0, y: 0 };

  // ── Init ──────────────────────────────────────────────────────────────────

  function init() {
    setGraphMode("architecture", false);
    buildSpreadSlider();
    buildRepulsionSlider();
    buildAnimationControls();
  }

  function getGraphPayload(mode) {
    // Older payloads may still include modes; always prefer their architecture
    // projection and never expose the detailed projection in this viewer.
    if (graph.modes && graph.modes[mode]) return graph.modes[mode];
    return graph;
  }

  function setGraphMode(mode, shouldRender) {
    stopAnimation();
    activeMode = "architecture";
    var payload = getGraphPayload("architecture");

    nodes = (payload.nodes || []).map(function (node) {
      return { ...node, x: 0, y: 0 };
    });
    edges = payload.edges || [];
    hoveredNode = null;
    selectedNode = null;
    spreadFactor = 1;
    computeDegrees();
    layoutForce();
    resize();

    if (graph.focusType) applyFocusFilter(graph.focusType);
    else fitToView();

    updateInfoText();
    buildLegend();
    buildSidebar();
    if (shouldRender) render();
  }

  function updateInfoText() {
    var focusSuffix = graph.focusType
      ? " · focused on " + graph.focusType.replace(/_/g, " ")
      : "";
    var animationSuffix = animationRunning ? " · animating" : "";
    document.getElementById("info").textContent =
      nodes.length +
      " nodes · " +
      edges.length +
      " edges · Architecture" +
      animationSuffix +
      focusSuffix;
  }

  // When opened via "Show Graph for This Table", highlight the matching
  // nodes, select the most connected one, and fit the view to just those
  // nodes so the enriched Purpose/metadata is immediately visible.
  function matchesFocusType(node, focusType) {
    if (node.type === focusType) return true;
    if (focusType === "biocore_application_components") {
      return ["node_molecule", "biocore_domain", "infrastructure"].includes(
        node.type,
      );
    }
    if (focusType === "biocore_components") {
      return node.type.indexOf("biocore_") === 0;
    }
    return false;
  }

  function applyFocusFilter(focusType) {
    var focusNodes = nodes.filter(function (n) {
      return matchesFocusType(n, focusType);
    });
    if (focusNodes.length === 0) {
      fitToView();
      return;
    }

    focusNodes.sort(function (a, b) {
      return (degreeMap[b.id] || 0) - (degreeMap[a.id] || 0);
    });

    fitToNodes(focusNodes);
    selectedNode = focusNodes[0];
  }

  function fitToNodes(list) {
    if (list.length === 0) return;
    var minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    list.forEach(function (n) {
      var r = nodeRadius(n.id);
      minX = Math.min(minX, n.x - r);
      minY = Math.min(minY, n.y - r);
      maxX = Math.max(maxX, n.x + r);
      maxY = Math.max(maxY, n.y + r);
    });
    var cw = cv.width / (window.devicePixelRatio || 1);
    var ch = cv.height / (window.devicePixelRatio || 1);
    var pad = 90,
      w = maxX - minX + pad * 2,
      h = maxY - minY + pad * 2;
    zoom = Math.min(cw / w, ch / h, 2.5);
    viewX = -(minX - pad) * zoom + (cw - w * zoom) / 2;
    viewY = -(minY - pad) * zoom + (ch - h * zoom) / 2;
  }

  function computeDegrees() {
    degreeMap = {};
    edges.forEach(function (e) {
      degreeMap[e.from] = (degreeMap[e.from] || 0) + 1;
      degreeMap[e.to] = (degreeMap[e.to] || 0) + 1;
    });
  }

  function nodeRadius(id) {
    return NODE_R + Math.min((degreeMap[id] || 0) * 2.5, 18);
  }

  // ── Force-directed layout (Fruchterman-Reingold) ──────────────────────────

  function layoutForce() {
    const n = nodes.length;
    if (n === 0) return;

    // Fall back to grid when no edges connect the actual nodes (e.g. pure routes)
    var nodeIds = new Set(
      nodes.map(function (nd) {
        return nd.id;
      }),
    );
    var activeEdges = edges.filter(function (e) {
      return nodeIds.has(e.from) && nodeIds.has(e.to);
    });
    if (activeEdges.length === 0) {
      layoutGrid();
      saveBasePositions();
      return;
    }

    const k = Math.sqrt((900 * 700) / n) * 0.9;

    // Nodes with no edges need a stronger gravity pull to avoid outer ring
    var connectedIds = new Set();
    activeEdges.forEach(function (e) {
      connectedIds.add(e.from);
      connectedIds.add(e.to);
    });
    var isolatedCount = nodes.filter(function (nd) {
      return !connectedIds.has(nd.id);
    }).length;
    // Scale gravity: stronger when many isolated nodes exist
    // Increased base gravity from 0.008 to 0.025 to break circular patterns
    var gravityStrength = 0.025 + (isolatedCount / n) * 0.08;

    // Start positions on a circle with random jitter to avoid symmetry collapse
    nodes.forEach(function (node, i) {
      var angle = (i / n) * 2 * Math.PI;
      var r = k * Math.sqrt(n) * 0.3;
      // Add random jitter to break perfect circular symmetry
      var jitterAngle = (Math.random() - 0.5) * 0.4;
      var jitterRadius = (Math.random() - 0.5) * r * 0.3;
      node.x = Math.cos(angle + jitterAngle) * (r + jitterRadius);
      node.y = Math.sin(angle + jitterAngle) * (r + jitterRadius);
    });

    var temp = 100;

    // Increased iterations from 200 to 300 for better convergence
    for (var iter = 0; iter < 300; iter++) {
      var disp = nodes.map(function () {
        return { x: 0, y: 0 };
      });

      // Repulsion: every pair
      for (var i = 0; i < n; i++) {
        for (var j = i + 1; j < n; j++) {
          var dx = nodes[j].x - nodes[i].x;
          var dy = nodes[j].y - nodes[i].y;
          var dist = Math.sqrt(dx * dx + dy * dy) || 0.1;
          var rep = (k * k * repulsionFactor) / dist;
          var fx = (dx / dist) * rep;
          var fy = (dy / dist) * rep;
          disp[i].x -= fx;
          disp[i].y -= fy;
          disp[j].x += fx;
          disp[j].y += fy;
        }
      }

      // Attraction: only edges that connect known nodes
      activeEdges.forEach(function (e) {
        var ui = nodes.findIndex(function (nd) {
          return nd.id === e.from;
        });
        var vi = nodes.findIndex(function (nd) {
          return nd.id === e.to;
        });
        if (ui < 0 || vi < 0) return;
        var dx = nodes[vi].x - nodes[ui].x;
        var dy = nodes[vi].y - nodes[ui].y;
        var dist = Math.sqrt(dx * dx + dy * dy) || 0.1;
        var att = (dist * dist) / k;
        var fx = (dx / dist) * att;
        var fy = (dy / dist) * att;
        disp[ui].x += fx;
        disp[ui].y += fy;
        disp[vi].x -= fx;
        disp[vi].y -= fy;
      });

      // Gravity toward center — prevents isolated nodes from forming outer ring
      nodes.forEach(function (node, i) {
        disp[i].x -= node.x * gravityStrength;
        disp[i].y -= node.y * gravityStrength;
      });

      // Apply displacement capped at temperature
      nodes.forEach(function (node, i) {
        var d = Math.sqrt(disp[i].x * disp[i].x + disp[i].y * disp[i].y) || 0.1;
        node.x += (disp[i].x / d) * Math.min(d, temp);
        node.y += (disp[i].y / d) * Math.min(d, temp);
      });

      // Cool down temperature more gradually (0.92 -> 0.94) for smoother convergence
      temp *= 0.94;
    }
    saveBasePositions();
  }

  // Grid layout for disconnected graphs (e.g. pure route lists)
  function layoutGrid() {
    var cols = Math.ceil(Math.sqrt(nodes.length * 1.6));
    var spacingX = NODE_R * 2 + 50,
      spacingY = NODE_R * 2 + 46;
    nodes.forEach(function (node, i) {
      var col = i % cols,
        row = Math.floor(i / cols);
      node.x = (col - (cols - 1) / 2) * spacingX;
      node.y = (row - Math.floor(nodes.length / cols) / 2) * spacingY;
    });
  }

  // Saves positions after layout so the spread slider can scale from them
  function saveBasePositions() {
    baseNodes = nodes.map(function (n) {
      return { x: n.x, y: n.y };
    });
  }

  function applySpread(factor) {
    if (baseNodes.length === 0) return;
    var cx = 0,
      cy = 0;
    baseNodes.forEach(function (b) {
      cx += b.x;
      cy += b.y;
    });
    cx /= baseNodes.length;
    cy /= baseNodes.length;
    nodes.forEach(function (node, i) {
      node.x = cx + (baseNodes[i].x - cx) * factor;
      node.y = cy + (baseNodes[i].y - cy) * factor;
    });
  }

  function buildSpreadSlider() {
    var toolbar = document.getElementById("toolbar");
    var sep = document.createElement("span");
    sep.className = "sep";

    var label = document.createElement("label");
    label.className = "spread-wrap";
    label.title = "Spread nodes apart or together";
    label.innerHTML =
      '<span class="spread-icon">⊹</span>' +
      '<input id="sliderSpread" type="range" min="20" max="300" value="100" />' +
      '<span id="spreadVal" class="spread-val">1×</span>';

    toolbar.insertBefore(sep, document.getElementById("info"));
    toolbar.insertBefore(label, document.getElementById("info"));

    document
      .getElementById("sliderSpread")
      .addEventListener("input", function (e) {
        spreadFactor = e.target.value / 100;
        document.getElementById("spreadVal").textContent =
          spreadFactor.toFixed(1) + "×";
        applySpread(spreadFactor);
        fitToView();
        render();
      });
  }

  function buildRepulsionSlider() {
    var toolbar = document.getElementById("toolbar");
    var sep = document.createElement("span");
    sep.className = "sep";

    var label = document.createElement("label");
    label.className = "force-wrap";
    label.title =
      "Repulsion strength; changing it starts or updates the layout animation";
    label.innerHTML =
      '<span class="force-icon" aria-label="Repulsion">✣</span>' +
      '<span class="force-name">Repulsion</span>' +
      '<input id="sliderRepulsion" type="range" min="25" max="250" value="100" />' +
      '<span id="repulsionVal" class="force-val">1.00×</span>';

    toolbar.insertBefore(sep, document.getElementById("info"));
    toolbar.insertBefore(label, document.getElementById("info"));

    document
      .getElementById("sliderRepulsion")
      .addEventListener("input", function (e) {
        repulsionFactor = e.target.value / 100;
        document.getElementById("repulsionVal").textContent =
          repulsionFactor.toFixed(2) + "×";

        if (animationState) {
          animationState.repulsion = repulsionFactor;
        } else {
          // Moving this control is itself a request to see the force change.
          // The canvas remains interactive while the RAF continues running.
          startAnimation();
        }
      });
  }

  function buildAnimationControls() {
    var animateButton = document.getElementById("btnAnimate");
    var resetButton = document.getElementById("btnReset");
    if (!animateButton || !resetButton) return;

    animateButton.addEventListener("click", function () {
      if (animationRunning) {
        stopAnimation();
        render();
      } else {
        startAnimation();
      }
    });
    resetButton.addEventListener("click", resetLayout);
    updateAnimationButton();
  }

  function updateAnimationButton() {
    var button = document.getElementById("btnAnimate");
    if (!button) return;
    button.textContent = animationRunning ? "⏸ Stop" : "▶ Animate";
    button.title = animationRunning
      ? "Stop the layout animation"
      : "Animate the force-directed layout";
    button.classList.toggle("active", animationRunning);
  }

  function stopAnimation() {
    animationRunning = false;
    if (animationFrame !== null) {
      cancelAnimationFrame(animationFrame);
      animationFrame = null;
    }
    animationState = null;
    updateAnimationButton();
    updateInfoText();
  }

  function restoreBasePositions() {
    nodes.forEach(function (node, i) {
      var base = baseNodes[i];
      if (!base) return;
      node.x = base.x;
      node.y = base.y;
    });
  }

  function resetLayout() {
    stopAnimation();
    restoreBasePositions();
    spreadFactor = 1;
    repulsionFactor = 1;

    var slider = document.getElementById("sliderSpread");
    if (slider) slider.value = "100";
    var spreadValue = document.getElementById("spreadVal");
    if (spreadValue) spreadValue.textContent = "1×";

    var repulsionSlider = document.getElementById("sliderRepulsion");
    if (repulsionSlider) repulsionSlider.value = "100";
    var repulsionValue = document.getElementById("repulsionVal");
    if (repulsionValue) repulsionValue.textContent = "1.00×";

    hoveredNode = null;
    selectedNode = null;
    if (graph.focusType) applyFocusFilter(graph.focusType);
    else fitToView();

    updateInfoText();
    buildSidebar();
    render();
  }

  function createAnimationState() {
    var nodeIds = new Set(
      nodes.map(function (node) {
        return node.id;
      }),
    );
    var activeEdges = edges.filter(function (edge) {
      return nodeIds.has(edge.from) && nodeIds.has(edge.to);
    });
    var nodeIndex = {};
    nodes.forEach(function (node, index) {
      nodeIndex[node.id] = index;
    });

    var connectedIds = new Set();
    activeEdges.forEach(function (edge) {
      connectedIds.add(edge.from);
      connectedIds.add(edge.to);
    });
    var isolatedCount = nodes.filter(function (node) {
      return !connectedIds.has(node.id);
    }).length;
    var gravityStrength =
      0.008 + (isolatedCount / Math.max(nodes.length, 1)) * 0.04;

    return {
      activeEdges: activeEdges,
      nodeIndex: nodeIndex,
      k: Math.sqrt((900 * 700) / Math.max(nodes.length, 1)) * 0.9,
      repulsion: repulsionFactor,
      gravityStrength: gravityStrength,
      temperature: 28,
      iteration: 0,
      maxIterations: 180,
    };
  }

  function runAnimationStep(state) {
    var disp = nodes.map(function () {
      return { x: 0, y: 0 };
    });

    // A single visible force step per animation frame makes the repulsion
    // understandable instead of teleporting directly to the final layout.
    for (var i = 0; i < nodes.length; i++) {
      for (var j = i + 1; j < nodes.length; j++) {
        var dx = nodes[j].x - nodes[i].x;
        var dy = nodes[j].y - nodes[i].y;
        var dist = Math.sqrt(dx * dx + dy * dy) || 0.1;
        var rep = (state.k * state.k * state.repulsion * 1.35) / dist;
        var fx = (dx / dist) * rep;
        var fy = (dy / dist) * rep;
        disp[i].x -= fx;
        disp[i].y -= fy;
        disp[j].x += fx;
        disp[j].y += fy;
      }
    }

    state.activeEdges.forEach(function (edge) {
      var fromIndex = state.nodeIndex[edge.from];
      var toIndex = state.nodeIndex[edge.to];
      if (fromIndex === undefined || toIndex === undefined) return;

      var dx = nodes[toIndex].x - nodes[fromIndex].x;
      var dy = nodes[toIndex].y - nodes[fromIndex].y;
      var dist = Math.sqrt(dx * dx + dy * dy) || 0.1;
      var att = (dist * dist) / state.k;
      var fx = (dx / dist) * att;
      var fy = (dy / dist) * att;
      disp[fromIndex].x += fx;
      disp[fromIndex].y += fy;
      disp[toIndex].x -= fx;
      disp[toIndex].y -= fy;
    });

    nodes.forEach(function (node, index) {
      disp[index].x -= node.x * state.gravityStrength;
      disp[index].y -= node.y * state.gravityStrength;

      var d =
        Math.sqrt(
          disp[index].x * disp[index].x + disp[index].y * disp[index].y,
        ) || 0.1;
      node.x += (disp[index].x / d) * Math.min(d, state.temperature);
      node.y += (disp[index].y / d) * Math.min(d, state.temperature);
    });

    state.temperature *= 0.965;
    state.iteration += 1;
    animationIteration = state.iteration;
    return state.iteration < state.maxIterations;
  }

  function startAnimation() {
    if (nodes.length < 2) return;
    stopAnimation();
    animationState = createAnimationState();
    animationRunning = true;
    updateAnimationButton();
    updateInfoText();
    render();
    animationFrame = requestAnimationFrame(animateFrame);
  }

  function animateFrame() {
    if (!animationRunning || !animationState) return;

    var hasMore = runAnimationStep(animationState);
    render();
    if (hasMore) {
      animationFrame = requestAnimationFrame(animateFrame);
      return;
    }

    animationRunning = false;
    animationFrame = null;
    animationState = null;
    // Keep the user's current camera. Fit remains an explicit action so
    // touching the canvas or zooming during the animation is not undone.
    updateAnimationButton();
    updateInfoText();
    render();
  }

  // ── Render ────────────────────────────────────────────────────────────────

  function render() {
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.save();
    ctx.translate(viewX, viewY);
    ctx.scale(zoom, zoom);

    // Edges first
    edges.forEach(function (e) {
      var from = nodes.find(function (nd) {
        return nd.id === e.from;
      });
      var to = nodes.find(function (nd) {
        return nd.id === e.to;
      });
      if (!from || !to) return;

      // Hover highlights edges without dimming; click dims unconnected edges
      var isSelected =
        selectedNode &&
        (selectedNode.id === e.from || selectedNode.id === e.to);
      var isHovered =
        hoveredNode && (hoveredNode.id === e.from || hoveredNode.id === e.to);
      var highlighted = isSelected || isHovered;
      var alpha = selectedNode && !isSelected ? 0.12 : 1;

      drawEdge(from, to, e.relation, e.confidence, highlighted, alpha);
    });

    // Nodes on top
    nodes.forEach(function (node) {
      var connected =
        !selectedNode ||
        selectedNode.id === node.id ||
        edges.some(function (e) {
          return (
            (e.from === selectedNode.id && e.to === node.id) ||
            (e.to === selectedNode.id && e.from === node.id)
          );
        });
      var alpha = selectedNode && !connected ? 0.18 : 1;
      drawNode(node, node === hoveredNode || node === selectedNode, alpha);
    });

    ctx.restore();
  }

  function drawNode(node, highlighted, alpha) {
    var color = NODE_COLORS[node.type] || DEFAULT_COLOR;
    var r = nodeRadius(node.id);

    ctx.globalAlpha = alpha;
    if (highlighted) {
      ctx.shadowColor = color;
      ctx.shadowBlur = 22;
    }

    // Circle fill — 42% opacity on dark bg for visibility without washing out color
    ctx.beginPath();
    ctx.arc(node.x, node.y, r, 0, Math.PI * 2);
    ctx.fillStyle = highlighted ? color : color + "42";
    ctx.strokeStyle = color;
    ctx.lineWidth = highlighted ? 2.5 : 2;
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Label inside circle (truncated)
    var maxChars = Math.floor(r / 4.5);
    var label =
      node.label.length > maxChars
        ? node.label.slice(0, maxChars - 1) + "…"
        : node.label;
    ctx.fillStyle = highlighted ? "#1e1e2e" : color;
    ctx.font =
      (highlighted ? "bold " : "") +
      "11px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, node.x, node.y);

    ctx.globalAlpha = 1;
  }

  function drawEdge(from, to, relation, confidence, highlighted, alpha) {
    var color = EDGE_COLORS[relation] || EDGE_COLORS.imports;
    var rFrom = nodeRadius(from.id),
      rTo = nodeRadius(to.id);
    var start = circleEdge(from.x, from.y, to.x, to.y, rFrom);
    var end = circleEdge(to.x, to.y, from.x, from.y, rTo);

    // Calculate line width based on confidence
    // Increased minimum width from 1.5 to 2 for better visibility
    var baseWidth = 2;
    if (confidence !== undefined) {
      if (confidence >= 0.85) baseWidth = 3.5;
      else if (confidence >= 0.7) baseWidth = 3;
      else if (confidence >= 0.5) baseWidth = 2.5;
      else baseWidth = 2;
    }

    // Calculate opacity based on confidence
    // Increased base opacity from 0.3 to 0.5 so low-confidence edges are visible
    var confidenceAlpha = 1;
    if (confidence !== undefined) {
      confidenceAlpha = 0.5 + confidence * 0.5; // 0.5-1.0 range (was 0.3-1.0)
    }

    ctx.globalAlpha = alpha * confidenceAlpha;
    ctx.strokeStyle = highlighted ? color : color + "cc";
    ctx.lineWidth = highlighted ? baseWidth + 0.5 : baseWidth;

    // Add glow effect for high confidence relationships when highlighted
    if (highlighted && confidence !== undefined && confidence >= 0.85) {
      ctx.shadowColor = color;
      ctx.shadowBlur = 12;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
    }

    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();

    ctx.shadowBlur = 0; // Reset shadow

    drawArrow(
      end.x,
      end.y,
      Math.atan2(end.y - start.y, end.x - start.x),
      color,
      highlighted,
      confidenceAlpha,
    );

    if (highlighted && relation) {
      var mx = (start.x + end.x) / 2,
        my = (start.y + end.y) / 2;
      ctx.font = "10px sans-serif";

      // Include confidence percentage in label if available
      var label = relation;
      if (confidence !== undefined) {
        label += " (" + Math.round(confidence * 100) + "%)";
      }

      var lw = ctx.measureText(label).width + 10;
      ctx.fillStyle = "#1e1e2e";
      ctx.beginPath();
      ctx.roundRect(mx - lw / 2, my - 9, lw, 18, 4);
      ctx.fill();
      ctx.fillStyle = color;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, mx, my);
    }

    ctx.globalAlpha = 1;
  }

  function circleEdge(cx, cy, tx, ty, r) {
    var dx = tx - cx,
      dy = ty - cy;
    var dist = Math.sqrt(dx * dx + dy * dy) || 1;
    return { x: cx + (dx / dist) * r, y: cy + (dy / dist) * r };
  }

  function drawArrow(x, y, angle, color, highlighted, confidenceAlpha) {
    var size = highlighted ? 10 : 7;
    ctx.fillStyle = highlighted ? color : color + "cc";
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(
      x - size * Math.cos(angle - 0.38),
      y - size * Math.sin(angle - 0.38),
    );
    ctx.lineTo(
      x - size * Math.cos(angle + 0.38),
      y - size * Math.sin(angle + 0.38),
    );
    ctx.closePath();
    ctx.fill();
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // ── Tooltip ───────────────────────────────────────────────────────────────

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(
      /[&<>\"']/g,
      function (char) {
        return {
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        }[char];
      },
    );
  }

  function showTooltip(node, sx, sy) {
    var color = NODE_COLORS[node.type] || DEFAULT_COLOR;
    var html = '<div class="tt-name">' + escapeHtml(node.label) + "</div>";
    html +=
      '<div class="tt-badge" style="color:' +
      escapeHtml(color) +
      ";border-color:" +
      escapeHtml(color) +
      '40">' +
      escapeHtml(node.type.replace(/_/g, " ")) +
      "</div>";

    if (node.purpose && node.purpose !== "-") {
      html +=
        '<div class="tt-row"><span class="tt-k">Purpose</span><span class="tt-v">' +
        escapeHtml(node.purpose) +
        "</span></div>";
    }

    if (node.extra) {
      node.extra.split(" | ").forEach(function (part) {
        var sep = part.indexOf(": ");
        if (sep < 0) return;
        var k = part.slice(0, sep),
          v = part.slice(sep + 2);
        if (v && v !== "-") {
          html +=
            '<div class="tt-row"><span class="tt-k">' +
            escapeHtml(k) +
            '</span><span class="tt-v">' +
            escapeHtml(v) +
            "</span></div>";
        }
      });
    }

    if (node.file) {
      html +=
        '<div class="tt-row"><span class="tt-k">File</span><span class="tt-v tt-file">' +
        escapeHtml(node.file) +
        "</span></div>";
    }

    var out = edges.filter(function (e) {
      return e.from === node.id;
    });
    var inc = edges.filter(function (e) {
      return e.to === node.id;
    });
    if (out.length) {
      html +=
        '<div class="tt-row"><span class="tt-k">→</span><span class="tt-v">' +
        out
          .map(function (e) {
            var confidenceText = "";
            var confidenceColor = "#cdd6f4";
            if (e.confidence !== undefined) {
              var percent = Math.round(e.confidence * 100);
              confidenceText = " (" + percent + "%)";
              if (e.confidence >= 0.85)
                confidenceColor = "#a6e3a1"; // Verde - alta
              else if (e.confidence >= 0.7)
                confidenceColor = "#89dceb"; // Cyan - media-alta
              else if (e.confidence >= 0.5)
                confidenceColor = "#f9e2af"; // Amarillo - media
              else confidenceColor = "#f38ba8"; // Rojo - baja
            }
            return (
              "<em>" +
              escapeHtml(e.to) +
              "</em> <small>" +
              escapeHtml(e.relation) +
              '<span style="color:' +
              confidenceColor +
              '">' +
              confidenceText +
              "</span></small>"
            );
          })
          .join(", ") +
        "</span></div>";
    }
    if (inc.length) {
      html +=
        '<div class="tt-row"><span class="tt-k">←</span><span class="tt-v">' +
        inc
          .map(function (e) {
            var confidenceText = "";
            var confidenceColor = "#cdd6f4";
            if (e.confidence !== undefined) {
              var percent = Math.round(e.confidence * 100);
              confidenceText = " (" + percent + "%)";
              if (e.confidence >= 0.85) confidenceColor = "#a6e3a1";
              else if (e.confidence >= 0.7) confidenceColor = "#89dceb";
              else if (e.confidence >= 0.5) confidenceColor = "#f9e2af";
              else confidenceColor = "#f38ba8";
            }
            return (
              "<em>" +
              escapeHtml(e.from) +
              "</em> <small>" +
              escapeHtml(e.relation) +
              '<span style="color:' +
              confidenceColor +
              '">' +
              confidenceText +
              "</span></small>"
            );
          })
          .join(", ") +
        "</span></div>";
    }

    tooltip.innerHTML = html;
    tooltip.style.display = "block";

    var cw = cv.clientWidth,
      ch = cv.clientHeight;
    var tw = tooltip.offsetWidth || 270,
      th = tooltip.offsetHeight || 80;
    var tx = sx + 18,
      ty = sy - 10;
    if (tx + tw > cw - 16) tx = sx - tw - 18;
    if (ty + th > ch - 16) ty = ch - th - 16;
    if (ty < 8) ty = 8;
    tooltip.style.left = tx + "px";
    tooltip.style.top = ty + "px";
  }

  // ── Events ────────────────────────────────────────────────────────────────

  function pointerScreenPosition(e) {
    var rect = cv.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function pointerDistance(a, b) {
    var dx = b.x - a.x,
      dy = b.y - a.y;
    return Math.sqrt(dx * dx + dy * dy) || 1;
  }

  function pointerCenter(a, b) {
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  function beginPinch() {
    var points = Array.from(activePointers.values());
    if (points.length < 2) return;
    var center = pointerCenter(points[0], points[1]);
    pinchStartDistance = pointerDistance(points[0], points[1]);
    pinchStartZoom = zoom;
    pinchStartCenter = {
      x: (center.x - viewX) / zoom,
      y: (center.y - viewY) / zoom,
    };
    pointerMoved = true;
    dragging = false;
    pointerTargetNode = null;
  }

  function updatePinch() {
    var points = Array.from(activePointers.values());
    if (points.length < 2 || pinchStartDistance <= 0) return;
    var center = pointerCenter(points[0], points[1]);
    zoom = Math.max(
      0.15,
      Math.min(
        5,
        pinchStartZoom *
          (pointerDistance(points[0], points[1]) / pinchStartDistance),
      ),
    );
    viewX = center.x - pinchStartCenter.x * zoom;
    viewY = center.y - pinchStartCenter.y * zoom;
    render();
  }

  function updateHover(e, position) {
    if (e.pointerType !== "mouse") {
      tooltip.style.display = "none";
      return;
    }

    var wp = screenToWorld(position.x, position.y);
    var hit = findNode(wp.x, wp.y);
    if (hit !== hoveredNode) {
      hoveredNode = hit;
      cv.style.cursor = hit ? "pointer" : "grab";
      render();
    }
    if (hit) showTooltip(hit, position.x, position.y);
    else tooltip.style.display = "none";
  }

  cv.addEventListener("pointerdown", function (e) {
    if (e.pointerType === "mouse" && e.button !== 0) return;

    var position = pointerScreenPosition(e);
    activePointers.set(e.pointerId, position);
    if (cv.setPointerCapture) cv.setPointerCapture(e.pointerId);

    if (activePointers.size >= 2) {
      beginPinch();
      return;
    }

    pointerStart = position;
    pointerMoved = false;
    var wp = screenToWorld(position.x, position.y);
    pointerTargetNode = findNode(wp.x, wp.y);
    dragging = !pointerTargetNode;
    dragStart = position;
    viewStart = { x: viewX, y: viewY };
    cv.style.cursor = dragging ? "grabbing" : "pointer";
  });

  cv.addEventListener("pointermove", function (e) {
    var position = pointerScreenPosition(e);
    if (activePointers.has(e.pointerId)) {
      activePointers.set(e.pointerId, position);
    }

    if (activePointers.size >= 2) {
      updatePinch();
      return;
    }

    if (pointerStart && activePointers.has(e.pointerId)) {
      var dx = position.x - pointerStart.x;
      var dy = position.y - pointerStart.y;
      if (Math.sqrt(dx * dx + dy * dy) > 5) pointerMoved = true;
    }

    if (dragging && activePointers.has(e.pointerId)) {
      viewX = viewStart.x + (position.x - dragStart.x);
      viewY = viewStart.y + (position.y - dragStart.y);
      render();
      return;
    }

    updateHover(e, position);
  });

  cv.addEventListener("pointerup", function (e) {
    var wasSinglePointer = activePointers.size === 1;
    var shouldSelect =
      wasSinglePointer &&
      !pointerMoved &&
      pointerTargetNode &&
      activePointers.has(e.pointerId);

    if (shouldSelect) {
      selectedNode =
        selectedNode && selectedNode.id === pointerTargetNode.id
          ? null
          : pointerTargetNode;
      render();
      if (selectedNode) renderSidebarDetail(selectedNode);
    }

    activePointers.delete(e.pointerId);
    if (cv.hasPointerCapture && cv.hasPointerCapture(e.pointerId)) {
      cv.releasePointerCapture(e.pointerId);
    }

    if (activePointers.size === 0) {
      dragging = false;
      pointerStart = null;
      pointerTargetNode = null;
      pinchStartDistance = 0;
      cv.style.cursor = hoveredNode ? "pointer" : "grab";
    } else if (activePointers.size === 1) {
      // A remaining finger starts a fresh gesture; never inherit a stale tap.
      pointerStart = null;
      pointerTargetNode = null;
      dragging = false;
      pinchStartDistance = 0;
    }
  });

  cv.addEventListener("pointercancel", function (e) {
    activePointers.delete(e.pointerId);
    if (cv.hasPointerCapture && cv.hasPointerCapture(e.pointerId)) {
      cv.releasePointerCapture(e.pointerId);
    }
    if (activePointers.size === 0) {
      dragging = false;
      pointerStart = null;
      pointerTargetNode = null;
      pinchStartDistance = 0;
      tooltip.style.display = "none";
      cv.style.cursor = "grab";
    }
  });

  cv.addEventListener("pointerleave", function (e) {
    if (e.pointerType === "mouse" && activePointers.size === 0) {
      tooltip.style.display = "none";
    }
  });

  cv.addEventListener(
    "wheel",
    function (e) {
      e.preventDefault();
      var rect = cv.getBoundingClientRect();
      var sx = e.clientX - rect.left,
        sy = e.clientY - rect.top;
      var factor = e.deltaY < 0 ? 1.12 : 0.89;
      var wx = (sx - viewX) / zoom,
        wy = (sy - viewY) / zoom;
      zoom = Math.max(0.15, Math.min(5, zoom * factor));
      viewX = sx - wx * zoom;
      viewY = sy - wy * zoom;
      render();
    },
    { passive: false },
  );

  window.addEventListener("resize", function () {
    resize();
    render();
  });

  window.addEventListener("message", function (e) {
    if (e.data && e.data.type === "theme") {
      document.body.classList.toggle("light", !e.data.dark);
      render();
    }
  });

  document.getElementById("btnFit").addEventListener("click", function () {
    fitToView();
    render();
  });
  document.getElementById("btnZoomIn").addEventListener("click", function () {
    zoom = Math.min(5, zoom * 1.2);
    render();
  });
  document.getElementById("btnZoomOut").addEventListener("click", function () {
    zoom = Math.max(0.15, zoom * 0.82);
    render();
  });

  // ── Helpers ───────────────────────────────────────────────────────────────

  function screenToWorld(sx, sy) {
    return { x: (sx - viewX) / zoom, y: (sy - viewY) / zoom };
  }

  function findNode(wx, wy) {
    for (var i = nodes.length - 1; i >= 0; i--) {
      var r = nodeRadius(nodes[i].id);
      var dx = wx - nodes[i].x,
        dy = wy - nodes[i].y;
      if (dx * dx + dy * dy <= r * r) return nodes[i];
    }
    return null;
  }

  function resize() {
    var wrap = document.getElementById("canvas-wrap");
    var dpr = window.devicePixelRatio || 1;
    cv.width = wrap.clientWidth * dpr;
    cv.height = wrap.clientHeight * dpr;
    cv.style.width = wrap.clientWidth + "px";
    cv.style.height = wrap.clientHeight + "px";
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function fitToView() {
    if (nodes.length === 0) return;
    var minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    nodes.forEach(function (n) {
      var r = nodeRadius(n.id);
      minX = Math.min(minX, n.x - r);
      minY = Math.min(minY, n.y - r);
      maxX = Math.max(maxX, n.x + r);
      maxY = Math.max(maxY, n.y + r);
    });
    var cw = cv.width / (window.devicePixelRatio || 1);
    var ch = cv.height / (window.devicePixelRatio || 1);
    var pad = 70,
      w = maxX - minX + pad * 2,
      h = maxY - minY + pad * 2;
    zoom = Math.min(cw / w, ch / h, 2.5);
    viewX = -(minX - pad) * zoom + (cw - w * zoom) / 2;
    viewY = -(minY - pad) * zoom + (ch - h * zoom) / 2;
  }

  function buildLegend() {
    var seen = new Set();
    nodes.forEach(function (n) {
      seen.add(n.type);
    });

    var legend = document.getElementById("legend");
    var html = "";

    // Node types legend
    seen.forEach(function (t) {
      var c = NODE_COLORS[t] || DEFAULT_COLOR;
      html +=
        '<span class="leg"><span class="leg-dot" style="background:' +
        c +
        '"></span>' +
        t.replace(/_/g, " ") +
        "</span>";
    });

    // Confidence scale legend (updated opacity range: 0.5-1.0)
    html += '<span class="leg-sep">|</span>';
    html +=
      '<span class="leg leg-conf"><span class="leg-line" style="background:#a6e3a1; opacity:1; width:26px; height:3.5px"></span>High (85%+)</span>';
    html +=
      '<span class="leg leg-conf"><span class="leg-line" style="background:#89dceb; opacity:0.85; width:22px; height:3px"></span>Med (70-85%)</span>';
    html +=
      '<span class="leg leg-conf"><span class="leg-line" style="background:#f9e2af; opacity:0.75; width:20px; height:2.5px"></span>Low (50-70%)</span>';
    html +=
      '<span class="leg leg-conf"><span class="leg-line" style="background:#f38ba8; opacity:0.65; width:18px; height:2px"></span>Very Low (<50%)</span>';

    legend.innerHTML = html;
  }

  // ── Sidebar ───────────────────────────────────────────────────────────────

  function buildSidebar() {
    var previous = document.getElementById("sidebar");
    if (previous) previous.remove();

    var sb = document.createElement("div");
    sb.id = "sidebar";
    sb.innerHTML =
      '<div class="sb-header">' +
      '<span id="sb-count">' +
      nodes.length +
      " nodes</span>" +
      '<span id="sb-edges-count">' +
      edges.length +
      " edges</span>" +
      "</div>" +
      '<input id="sb-search" type="text" placeholder="Search nodes\u2026" autocomplete="off" />' +
      '<div id="sb-list"></div>' +
      '<div id="sb-detail"></div>';

    document.getElementById("container").appendChild(sb);

    var initialList = nodes;

    // Pre-filter the sidebar to the focused table when opened from a .toon
    // file, so the enriched Purpose/metadata is visible without searching.
    if (graph.focusType) {
      var focusMatches = nodes.filter(function (n) {
        return n.type === graph.focusType;
      });
      if (focusMatches.length > 0) {
        initialList = focusMatches;
        document.getElementById("sb-search").value = graph.focusType.replace(
          /_/g,
          " ",
        );
        document.getElementById("sb-count").textContent =
          focusMatches.length + " nodes";
      }
    }

    renderSidebarList(initialList);

    if (selectedNode) {
      renderSidebarDetail(selectedNode);
    }

    document
      .getElementById("sb-search")
      .addEventListener("input", function (e) {
        var q = e.target.value.toLowerCase().trim();
        var filtered = q
          ? nodes.filter(function (n) {
              return (
                n.label.toLowerCase().includes(q) ||
                n.type.replace(/_/g, " ").includes(q)
              );
            })
          : nodes;
        document.getElementById("sb-count").textContent =
          filtered.length + " nodes";
        renderSidebarList(filtered);
      });
  }

  function renderSidebarList(list) {
    var container = document.getElementById("sb-list");
    container.innerHTML = list
      .slice()
      .sort(function (a, b) {
        var da = degreeMap[a.id] || 0,
          db = degreeMap[b.id] || 0;
        return db - da; // most connected first
      })
      .map(function (n) {
        var color = NODE_COLORS[n.type] || DEFAULT_COLOR;
        var deg = degreeMap[n.id] || 0;
        return (
          '<div class="sb-item" data-id="' +
          escapeHtml(n.id) +
          '">' +
          '<span class="sb-dot" style="background:' +
          escapeHtml(color) +
          '"></span>' +
          '<span class="sb-name">' +
          escapeHtml(n.label) +
          "</span>" +
          (deg ? '<span class="sb-deg">' + deg + "</span>" : "") +
          "</div>"
        );
      })
      .join("");

    container.querySelectorAll(".sb-item").forEach(function (item) {
      item.addEventListener("click", function () {
        var nodeId = item.dataset.id;
        var node = nodes.find(function (n) {
          return n.id === nodeId;
        });
        if (!node) return;

        // Select and center on node
        selectedNode = node;
        var cw = cv.clientWidth,
          ch = cv.clientHeight;
        viewX = cw / 2 - node.x * zoom;
        viewY = ch / 2 - node.y * zoom;
        render();
        renderSidebarDetail(node);

        // Highlight active item
        container.querySelectorAll(".sb-item").forEach(function (el) {
          el.classList.remove("sb-active");
        });
        item.classList.add("sb-active");
      });
    });
  }

  function renderSidebarDetail(node) {
    var detail = document.getElementById("sb-detail");
    var outEdges = edges.filter(function (e) {
      return e.from === node.id;
    });
    var inEdges = edges.filter(function (e) {
      return e.to === node.id;
    });

    var html =
      '<div class="sb-detail-title">' + escapeHtml(node.label) + "</div>";

    if (node.purpose && node.purpose !== "-") {
      html +=
        '<div class="tt-row"><span class="tt-k">Purpose</span><span class="tt-v">' +
        escapeHtml(node.purpose) +
        "</span></div>";
    }

    if (node.file) {
      html +=
        '<div class="tt-row"><span class="tt-k">File</span><span class="tt-v tt-file">' +
        escapeHtml(node.file) +
        "</span></div>";
    }

    if (node.extra) {
      node.extra.split(" | ").forEach(function (part) {
        var sep = part.indexOf(": ");
        if (sep < 0) return;
        var k = part.slice(0, sep),
          v = part.slice(sep + 2);
        if (v && v !== "-") {
          html +=
            '<div class="tt-row"><span class="tt-k">' +
            escapeHtml(k) +
            '</span><span class="tt-v">' +
            escapeHtml(v) +
            "</span></div>";
        }
      });
    }

    if (outEdges.length) {
      html +=
        '<div class="sb-detail-section">\u2192 calls (' +
        outEdges.length +
        ")</div>";
      html += outEdges
        .map(function (e) {
          var c = EDGE_COLORS[e.relation] || "#6c7086";
          return (
            '<div class="sb-edge-row" data-id="' +
            escapeHtml(e.to) +
            '" style="--ec:' +
            escapeHtml(c) +
            '">' +
            "<em>" +
            escapeHtml(e.to) +
            "</em> <small>" +
            escapeHtml(e.relation) +
            "</small></div>"
          );
        })
        .join("");
    }

    if (inEdges.length) {
      html +=
        '<div class="sb-detail-section">\u2190 used by (' +
        inEdges.length +
        ")</div>";
      html += inEdges
        .map(function (e) {
          var c = EDGE_COLORS[e.relation] || "#6c7086";
          return (
            '<div class="sb-edge-row" data-id="' +
            escapeHtml(e.from) +
            '" style="--ec:' +
            escapeHtml(c) +
            '">' +
            "<em>" +
            escapeHtml(e.from) +
            "</em> <small>" +
            escapeHtml(e.relation) +
            "</small></div>"
          );
        })
        .join("");
    }

    detail.innerHTML = html;

    // Click on an edge row to navigate to that node
    detail.querySelectorAll(".sb-edge-row").forEach(function (row) {
      row.addEventListener("click", function () {
        var targetId = row.dataset.id;
        var target = nodes.find(function (n) {
          return n.id === targetId;
        });
        if (!target) return;
        selectedNode = target;
        var cw = cv.clientWidth,
          ch = cv.clientHeight;
        viewX = cw / 2 - target.x * zoom;
        viewY = ch / 2 - target.y * zoom;
        render();
        renderSidebarDetail(target);
      });
    });
  }

  init();
})();
