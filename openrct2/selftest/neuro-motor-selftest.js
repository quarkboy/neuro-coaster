// Self-test for the neuroMotor patch (openrct2/patches/0001-neuro-motor.patch).
// Run it with scripts/motor-selftest.sh: it drives the virtual cursor, the
// camera and a few native windows, and prints one "[selftest]" line per check.

(function () {
  var passed = 0;
  var failed = 0;
  var skipped = 0;

  function log(text) {
    console.log("[selftest] " + text);
  }

  function check(name, ok, detail) {
    if (ok) {
      passed++;
    } else {
      failed++;
    }
    log((ok ? "PASS " : "FAIL ") + name + (detail === undefined ? "" : " - " + detail));
  }

  function skip(name, reason) {
    skipped++;
    log("SKIP " + name + " - " + reason);
  }

  function throws(fn) {
    try {
      fn();
      return false;
    } catch (error) {
      return true;
    }
  }

  function centre(rect) {
    return { x: Math.round((rect.left + rect.right) / 2), y: Math.round((rect.top + rect.bottom) / 2) };
  }

  // Runs steps one after another. A step returns nothing, a number of
  // milliseconds to wait, or a function that is polled until it returns true.
  function run(steps, done) {
    var index = 0;
    function next() {
      if (index >= steps.length) {
        done();
        return;
      }
      var step = steps[index++];
      var result;
      try {
        result = step();
      } catch (error) {
        check("step " + index + " ran", false, String(error));
      }
      if (typeof result === "number") {
        context.setTimeout(next, result);
      } else if (typeof result === "function") {
        var waited = 0;
        var poll = function () {
          waited += 20;
          if (result() || waited > 5000) {
            if (waited > 5000) {
              check("step " + index + " finished in time", false);
            }
            next();
          } else {
            context.setTimeout(poll, 20);
          }
        };
        context.setTimeout(poll, 20);
      } else {
        context.setTimeout(next, 0);
      }
    }
    next();
  }

  function moveAndWait(motor, target, cursor) {
    var from = motor.state();
    motor.moveTo({
      x: target.x,
      y: target.y,
      // A control point off the straight line gives the path a visible arc.
      controlX: (from.x + target.x) / 2 + (target.y - from.y) * 0.1,
      controlY: (from.y + target.y) / 2 - (target.x - from.x) * 0.1,
      durationMs: 450,
      cursor: cursor || "arrow",
    });
    return function () {
      return !motor.state().moving;
    };
  }

  // Steps that close a window the way a person would: pause to read it, move
  // to its X, click. getNumber returns null when the window was never opened.
  function clickClosed(motor, kind, getNumber) {
    function isOpen() {
      var number = getNumber();
      return number !== null && motor.inspectWindow(kind, number) !== null;
    }
    return [
      function () {
        return isOpen() ? 600 : undefined;
      },
      function () {
        if (isOpen()) {
          return moveAndWait(motor, centre(motor.inspectWindow(kind, getNumber()).widgets.close), "arrow");
        }
      },
      function () {
        if (isOpen()) {
          motor.click();
          motor.clickWidget(kind, getNumber(), "close", { activate: true, sound: false });
          return 300;
        }
      },
      function () {
        if (getNumber() !== null) {
          check(kind + " window is closed by clicking its X", motor.inspectWindow(kind, getNumber()) === null);
        }
      },
    ];
  }

  function main() {
    if (typeof ui === "undefined") {
      log("headless: neuroMotor is " + typeof globalThis.neuroMotor);
      return;
    }

    var motor = globalThis.neuroMotor;
    check("neuroMotor is registered", typeof motor === "object" && motor !== null);
    if (typeof motor !== "object" || motor === null) {
      log("DONE passed=" + passed + " failed=" + failed + " skipped=" + skipped);
      return;
    }

    var rideId = null;
    var staffId = null;
    var target = null;
    var focus = null;
    var loan = 0;
    var stoppedAt = 0;
    var pendingSetup = 0;

    var steps = [
      // The cursor appears once, here; everything after moves it from where it is.
      function () {
        check("version", motor.version === 1, "version=" + motor.version);
        motor.setCursor({ visible: true, x: 200, y: 300, cursor: "arrow" });
        var state = motor.state();
        check("setCursor places the cursor", state.visible && state.x === 200 && state.y === 300, JSON.stringify(state));
        check("state reports the screen size", state.screenWidth === ui.width && state.screenHeight === ui.height);
        check("unknown cursor is rejected", throws(function () { motor.setCursor({ cursor: "banana" }); }));
        check("unknown window kind is rejected", throws(function () { motor.inspectWindow("banana"); }));
        return 400;
      },

      // A scenario opens its objective in the middle of the screen; click it away first.
      function () {
        var objective = motor.inspectWindow("park");
        if (objective === null) {
          return;
        }
        return moveAndWait(motor, centre(objective.widgets.close), "arrow");
      },
      function () {
        if (motor.inspectWindow("park") === null) {
          return;
        }
        motor.click();
        motor.clickWidget("park", undefined, "close", { activate: true, sound: false });
        return 300;
      },
      function () {
        check("scenario objective window is closed", motor.inspectWindow("park") === null);
      },

      // A fresh scenario has no staff and no rides, so make one of each.
      function () {
        pendingSetup = 2;
        context.executeAction("staffhire", { autoPosition: true, staffType: 0, costumeIndex: 0, staffOrders: 0 }, function (result) {
          if (result.error) {
            log("setup: could not hire staff - " + result.errorMessage);
          }
          pendingSetup--;
        });
        var rideObject = objectManager.getAllObjects("ride").filter(function (object) {
          return object.shopItem === 255 && object.rideType.length > 0;
        })[0];
        var args = { rideType: rideObject.rideType[0], rideObject: rideObject.index, entranceObject: 0, colour1: 0, colour2: 0, inspectionInterval: 2 };
        context.executeAction("ridecreate", args, function (result) {
          if (result.error) {
            log("setup: could not create a ride - " + result.errorMessage);
          }
          pendingSetup--;
        });
        return function () {
          return pendingSetup === 0;
        };
      },
      // Cursor movement, press and ripple over a top toolbar button.
      function () {
        var toolbar = motor.inspectWindow("top_toolbar");
        check("top toolbar is inspectable", toolbar !== null && toolbar.widgets.staff.isVisible, JSON.stringify(toolbar && toolbar.widgets.staff));
        target = centre(toolbar.widgets.staff);
        return moveAndWait(motor, target, "hand_point");
      },
      function () {
        var state = motor.state();
        check("moveTo ends on the target", state.x === target.x && state.y === target.y && state.cursor === "hand_point", JSON.stringify(state));
        motor.click({ holdMs: 120 });
        check("click presses the cursor", motor.state().pressed);
        check("clickWidget on the toolbar", motor.clickWidget("top_toolbar", undefined, "staff", { activate: true, sound: false }));
        return 60;
      },
      function () {
        log("POSE press-and-ripple");
        return 400;
      },
      function () {
        check("click releases the cursor", !motor.state().pressed);
        var list = motor.inspectWindow("staff_list");
        check("toolbar button opened the staff list", list !== null, JSON.stringify(list && { x: list.x, y: list.y, page: list.page }));
        if (list === null) {
          return;
        }
        target = centre(list.widgets.tab_2);
        return moveAndWait(motor, target, "arrow");
      },
      function () {
        motor.click();
        check("clickWidget on a tab", motor.clickWidget("staff_list", undefined, "mechanics_tab", { activate: true, sound: false }));
        return 300;
      },
      function () {
        var list = motor.inspectWindow("staff_list");
        check("tab click switched the page", list !== null && list.widgets.mechanics_tab.isPressed, JSON.stringify(list && list.widgets.mechanics_tab));
        log("POSE staff-list-mechanics");
        return 300;
      },
      function () {
        var list = motor.inspectWindow("staff_list");
        target = centre(list.widgets.close);
        return moveAndWait(motor, target, "arrow");
      },
      function () {
        motor.click();
        motor.clickWidget("staff_list", undefined, "close", { activate: true, sound: false });
        return 300;
      },
      function () {
        check("close button closed the staff list", motor.inspectWindow("staff_list") === null);
      },

      // Opening windows directly, with a tab.
      function () {
        var finances = motor.openWindow("finances", { tab: 4 });
        check("openWindow finances on the marketing tab", finances !== null && finances.page === 4, JSON.stringify(finances));
        var inspected = motor.inspectWindow("finances");
        check("page-specific widgets follow the page", inspected.widgets.campaign_1.onPage && !inspected.widgets.loan_increase.onPage);
        check("off-page widget cannot be clicked", motor.clickWidget("finances", undefined, "loan_increase") === false);

        var summary = motor.openWindow("finances", { tab: 0 });
        check("openWindow switches the tab of an open window", summary !== null && summary.page === 0, JSON.stringify(summary));
        inspected = motor.inspectWindow("finances");
        target = centre(inspected.widgets.loan_increase);
        return moveAndWait(motor, target, "arrow");
      },
      function () {
        loan = park.bankLoan;
        motor.click();
        check("visual-only widget press", motor.clickWidget("finances", undefined, "loan_increase", { holdMs: 300 }));
        check("widget shows as pressed", motor.inspectWindow("finances").widgets.loan_increase.isPressed);
        return 150;
      },
      function () {
        log("POSE finances-loan-pressed");
        return 450;
      },
      function () {
        check("widget press is released", !motor.inspectWindow("finances").widgets.loan_increase.isPressed);
        check("visual-only press does not change the loan", park.bankLoan === loan, loan + " -> " + park.bankLoan);
      },
      ...clickClosed(motor, "finances", function () { return undefined; }),
      function () {
        // closeWindow is the instant, cursor-less way; open and close happen in one frame.
        check("research opens and closeWindow closes it", motor.openWindow("research") !== null && motor.closeWindow("research") === true && motor.inspectWindow("research") === null);
      },

      // Ride window.
      function () {
        var rides = map.rides;
        if (rides.length === 0) {
          skip("ride window", "the park has no rides");
          return;
        }
        rideId = rides[0].id;
        var opened = motor.openWindow("ride", { id: rideId });
        check("openWindow ride", opened !== null && opened.number === rideId && opened.page === 0, JSON.stringify(opened));
        var inspected = motor.inspectWindow("ride", rideId);
        check("ride main widgets are on the page", inspected !== null && inspected.widgets.open_light.onPage && !inspected.widgets.primary_price_increase.onPage);
        var incomeTab = inspected.widgets.tab_9;
        if (incomeTab.isVisible && !incomeTab.isDisabled) {
          opened = motor.openWindow("ride", { id: rideId, tab: 8 });
          inspected = motor.inspectWindow("ride", rideId);
          check("openWindow ride on the income tab", opened.page === 8 && inspected.widgets.primary_price_increase.onPage, JSON.stringify(opened));
        } else {
          skip("ride income tab", "this ride has no income tab: " + JSON.stringify(incomeTab));
        }
        check("unknown ride does not open", motor.openWindow("ride", { id: 9999 }) === null);
        return 300;
      },
      function () {
        if (rideId !== null) {
          log("POSE ride-window");
        }
      },
      ...clickClosed(motor, "ride", function () { return rideId; }),

      // Staff window.
      function () {
        var staff = map.getAllEntities("staff");
        if (staff.length === 0) {
          skip("staff window", "the park has no staff");
          return;
        }
        staffId = staff[0].id;
        var opened = motor.openWindow("staff", { id: staffId, tab: 1 });
        check("openWindow staff on the options tab", opened !== null && opened.number === staffId && opened.page === 1, JSON.stringify(opened));
        var guests = map.getAllEntities("guest");
        if (guests.length > 0) {
          check("a guest is not a staff window", motor.openWindow("staff", { id: guests[0].id }) === null);
        }
      },
      ...clickClosed(motor, "staff", function () { return staffId; }),

      // Projection and camera.
      function () {
        focus = { x: (map.size.x / 2) * 32 + 16 + 320, y: (map.size.y / 2) * 32 + 16, z: 112 };
        var id = motor.panTo({ x: focus.x, y: focus.y, z: focus.z, durationMs: 700 });
        check("panTo starts", typeof id === "number" && motor.state().panning, "id=" + id);
        return function () {
          return !motor.state().panning;
        };
      },
      function () {
        var screen = motor.worldToScreen(focus);
        var expected = { x: Math.round(ui.width / 2), y: Math.round(ui.height / 2) };
        check(
          "panTo centres the focus and worldToScreen agrees",
          screen !== null && screen.visible && Math.abs(screen.x - expected.x) <= 2 && Math.abs(screen.y - expected.y) <= 2,
          JSON.stringify({ screen: screen, expected: expected }),
        );
        target = { x: screen.x, y: screen.y };
        return moveAndWait(motor, target, "path_down");
      },
      function () {
        motor.click();
        log("POSE world-click");
        return 400;
      },
      function () {
        motor.panTo({ x: focus.x - 640, y: focus.y, z: focus.z, durationMs: 2000 });
        return 200;
      },
      function () {
        motor.cancel();
        stoppedAt = ui.mainViewport.left;
        check("cancel stops a pan", !motor.state().panning);
        return 200;
      },
      function () {
        check("a cancelled pan stays where it stopped", ui.mainViewport.left === stoppedAt);
        motor.setCursor({ cursor: "arrow" });
        log("DONE passed=" + passed + " failed=" + failed + " skipped=" + skipped);
      },
    ];

    // Give the park a moment to finish loading before driving the UI.
    context.setTimeout(function () {
      run(steps, function () {});
    }, 1500);
  }

  registerPlugin({
    name: "neuro-motor-selftest",
    version: "1.0.0",
    authors: ["neuro-coaster"],
    type: "local",
    licence: "MIT",
    targetApiVersion: 124,
    main: main,
  });
})();
