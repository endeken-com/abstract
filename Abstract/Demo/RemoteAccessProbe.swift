import AppKit
import SwiftUI
import AbstractCore

/// Demo mode's remote access check (ABS-219, ABS-220), against a local gateway:
/// `ABSTRACT_REMOTE_ACCESS_URL=http://localhost:8787 ABSTRACT_DEMO_REMOTE_ACCESS=1`.
///
/// It turns remote access on, makes a connection code the way "Connect an
/// assistant" does and writes it to `<demo root>/remote-code`. When the
/// consent sheet comes up it answers it as a person would: it ticks the
/// projects named in `ABSTRACT_DEMO_REMOTE_ACCESS_PROJECTS` (comma-separated;
/// "All projects" when unset) and clicks Allow. A `remote-deny-next` file
/// makes it click Deny instead, and `remote-ignore-next` leaves the sheet
/// alone until it runs out.
///
/// Then it watches the demo root: `remote-code-again` makes a new code,
/// `remote-edit` (holding project names) changes every grant's projects as
/// the grant editor does, `remote-revoke` revokes every grant, `remote-status`
/// logs, and `remote-off` turns remote access off.
/// `ABSTRACT_DEMO_REMOTE_ACCESS_SHOT=<png>` saves Settings › Devices with the
/// code on screen, and `ABSTRACT_DEMO_REMOTE_ACCESS_CONSENT_SHOT=<png>` the sheet.
enum RemoteAccessProbe {
    static func runIfRequested(_ model: AppModel, root: URL) {
        guard ProcessInfo.processInfo.environment["ABSTRACT_DEMO_REMOTE_ACCESS"] != nil else { return }
        Task { await run(model, root: root) }
    }

    private static func projectIds(_ model: AppModel, _ names: [String]) -> Set<String> {
        Set(model.projects.filter { names.contains($0.name) }.map(\.id))
    }

    private static func names(_ text: String) -> [String] {
        text.split(whereSeparator: { $0 == "," || $0 == "\n" }).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }

    private static func run(_ model: AppModel, root: URL) async {
        let env = ProcessInfo.processInfo.environment
        let access = model.remoteAccess
        let wanted = env["ABSTRACT_DEMO_REMOTE_ACCESS_PROJECTS"].map(names)
        access.setEnabled(true)
        guard await wait(30, { access.status == .connected }) else {
            log("remote access: FAIL not connected: \(access.status)")
            return
        }
        log("remote access: connected")
        await writeCode(access, to: root)
        if let shot = env["ABSTRACT_DEMO_REMOTE_ACCESS_SHOT"] {
            await shoot(model, to: shot)
        }
        var shotConsent = env["ABSTRACT_DEMO_REMOTE_ACCESS_CONSENT_SHOT"]
        var answered: String?
        while true {
            try? await Task.sleep(for: .milliseconds(300))
            if let prompt = access.consent, prompt.id != answered {
                answered = prompt.id
                let request = prompt.request
                log("remote access: consent sheet shown (\(request.clientDomain == nil ? "unverified" : "verified"), \(request.loopback ? "local app" : "remote"), scope \(request.scope.joined(separator: " ")))")
                if take(root, "remote-ignore-next") {
                    log("remote access: leaving the sheet to run out")
                    Task {
                        _ = await wait(200, { access.consent?.id != prompt.id })
                        log("remote access: sheet closed by itself")
                    }
                    continue
                }
                // As a person would: pick the projects, look, then click.
                if let wanted {
                    prompt.choice.allProjects = false
                    prompt.choice.selected = projectIds(model, wanted)
                } else {
                    prompt.choice.allProjects = true
                }
                try? await Task.sleep(for: .seconds(1.5))
                if let path = shotConsent {
                    shotConsent = nil
                    save(to: path, label: "consent")
                }
                if take(root, "remote-deny-next") {
                    prompt.deny()
                    log("remote access: clicked Deny")
                } else {
                    prompt.allow()
                    log("remote access: clicked Allow for \(wanted.map { "\($0.count) project(s)" } ?? "all projects")")
                }
            }
            if take(root, "remote-code-again") { await writeCode(access, to: root) }
            if let text = read(root, "remote-edit") {
                let ids = projectIds(model, names(text))
                for grant in access.grants where grant.isActive {
                    access.update(grant.id, projects: .only(ids), redactsHealthData: grant.redactsHealthData)
                }
                log("remote access: changed \(access.grants.filter(\.isActive).count) grant(s) to \(ids.count) project(s)")
            }
            if take(root, "remote-revoke") {
                for grant in access.grants where grant.isActive { access.revoke(grant.id) }
                log("remote access: revoked \(access.grants.count) grant(s)")
            }
            if take(root, "remote-off") {
                access.setEnabled(false)
                _ = await wait(15, { access.status == .off })
                log("remote access: off (\(access.status))")
                return
            }
            if take(root, "remote-status") {
                log("remote access: status \(access.status); grants \(access.grants.map { "\($0.clientName)=\($0.isActive ? "active" : "revoked")" })")
            }
        }
    }

    private static func writeCode(_ access: RemoteAccessService, to root: URL) async {
        await access.makeCode()
        guard let code = access.code else {
            log("remote access: FAIL code: \(access.codeError ?? "none")")
            return
        }
        let url = root.appendingPathComponent("remote-code")
        FileManager.default.createFile(atPath: url.path, contents: Data(code.code.utf8), attributes: [.posixPermissions: 0o600])
        log("remote access: code written")
    }

    private static func read(_ root: URL, _ name: String) -> String? {
        let url = root.appendingPathComponent(name)
        guard let data = FileManager.default.contents(atPath: url.path) else { return nil }
        try? FileManager.default.removeItem(at: url)
        return String(decoding: data, as: UTF8.self)
    }

    private static func save(to path: String, label: String) {
        guard let image = WindowCapture.image() ?? WindowCapture.image(method: .cacheDisplay) else { log("remote access: no \(label) shot"); return }
        try? image.write(to: URL(fileURLWithPath: path))
        log("remote access: \(label) shot \(path)")
    }

    private static func take(_ root: URL, _ name: String) -> Bool {
        let url = root.appendingPathComponent(name)
        guard FileManager.default.fileExists(atPath: url.path) else { return false }
        try? FileManager.default.removeItem(at: url)
        return true
    }

    private static func wait(_ seconds: Double, _ condition: () -> Bool) async -> Bool {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            if condition() { return true }
            try? await Task.sleep(for: .milliseconds(200))
        }
        return condition()
    }

    /// Settings › Devices, scrolled down to Remote access.
    private static func shoot(_ model: AppModel, to path: String) async {
        let tab = UserDefaults.standard.string(forKey: "settingsTab")
        defer {
            if let tab { UserDefaults.standard.set(tab, forKey: "settingsTab") } else { UserDefaults.standard.removeObject(forKey: "settingsTab") }
        }
        UserDefaults.standard.set(SettingsTab.devices.rawValue, forKey: "settingsTab")
        model.isSettingsOpen = true
        try? await Task.sleep(for: .seconds(Double(ProcessInfo.processInfo.environment["ABSTRACT_DEMO_REMOTE_ACCESS_WAIT"] ?? "") ?? 3))
        for fraction in [0.6, 0.8, 1.0] {
            scroll(to: fraction)
            try? await Task.sleep(for: .seconds(1.2))
            guard let image = WindowCapture.image() ?? WindowCapture.image(method: .cacheDisplay) else { log("remote access: no shot"); continue }
            let base = URL(fileURLWithPath: path)
            let out = URL(fileURLWithPath: base.deletingPathExtension().path + "-\(Int(fraction * 100))." + base.pathExtension)
            try? image.write(to: out)
            log("remote access: shot \(out.path)")
        }
    }

    private static var mainWindow: NSWindow? { NSApp.windows.first { $0.canBecomeMain && $0.isVisible } }

    private static func scroll(to fraction: CGFloat) {
        guard let scroll = scrollViews(mainWindow?.contentView)
            .max(by: { ($0.documentView?.frame.height ?? 0) < ($1.documentView?.frame.height ?? 0) }),
              let document = scroll.documentView else { return }
        let inset = scroll.contentView.contentInsets.top
        let target = max(0, document.frame.height - scroll.contentView.bounds.height + inset) * fraction - inset
        scroll.contentView.scroll(to: NSPoint(x: 0, y: document.isFlipped ? target : document.frame.height - scroll.contentView.bounds.height - target))
        scroll.reflectScrolledClipView(scroll.contentView)
    }

    private static func scrollViews(_ view: NSView?) -> [NSScrollView] {
        guard let view else { return [] }
        return ((view as? NSScrollView).map { [$0] } ?? []) + view.subviews.flatMap(scrollViews)
    }
}
