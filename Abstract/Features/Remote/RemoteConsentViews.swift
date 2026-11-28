import SwiftUI
import AppKit
import AbstractCore

/// The sheet a remote assistant's sign-in brings up on this Mac (ABS-220):
/// who is asking, where its access goes, what it may read, Allow or Deny.
/// Closing it or letting it run out denies.
struct RemoteConsentSheet: View {
    @Environment(AppModel.self) private var model
    @Bindable var prompt: RemoteConsentPrompt

    private var request: RemoteConsentRequest { prompt.request }

    var body: some View {
        VStack(alignment: .leading, spacing: Space.lg) {
            HStack(alignment: .top, spacing: Space.md) {
                Image(systemName: "person.badge.key").font(.system(size: 24)).foregroundStyle(Color.btTextSecondary)
                VStack(alignment: .leading, spacing: Space.xs) {
                    Text("Allow \(request.clientName) to read your open chats?")
                        .font(BTFont.ui(16, .semibold)).foregroundStyle(Color.btText)
                        .fixedSize(horizontal: false, vertical: true)
                    Text("Someone typed this Mac's connection code to connect it.")
                        .font(.btCallout).foregroundStyle(Color.btTextSecondary)
                }
            }

            VStack(alignment: .leading, spacing: Space.sm) {
                if let domain = request.clientDomain {
                    fact("checkmark.seal", "Published by \(domain).", tone: Color.btTextSecondary)
                } else {
                    fact("exclamationmark.triangle", "Unverified: this assistant named itself, so Abstract can't confirm who made it.",
                         tone: Color.btWarning)
                }
                fact("arrow.up.forward.square", "Its access goes to \(request.redirectHost).", tone: Color.btTextSecondary)
                if request.loopback {
                    fact("desktopcomputer.trianglebadge.exclamationmark",
                         "That's an app on the computer where the code was typed. Allow only if you just started connecting from it.",
                         tone: Color.btWarning)
                }
                fact("eye", "It can read open chats (\(scope)). It can't send, run or change anything, and code blocks and secrets are always hidden.",
                     tone: Color.btTextSecondary)
            }

            RemoteProjectsPicker(choice: $prompt.choice, name: request.clientName)

            HStack {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    Text("Denied by itself in \(RemoteConnectionCode(code: "", expiresAt: request.expiresAt).remaining(at: context.date)) without an answer.")
                        .font(.btCallout).foregroundStyle(Color.btTextTertiary).monospacedDigit()
                }
                Spacer()
                Button("Deny") { prompt.deny() }
                    .buttonStyle(.bt(.ghost)).keyboardShortcut(.cancelAction)
                Button("Allow") { prompt.allow() }
                    .buttonStyle(.bt(.primary)).keyboardShortcut(.defaultAction)
                    .disabled(prompt.choice.projects == nil)
            }
        }
        .padding(Space.xl)
        .frame(width: 480)
    }

    private var scope: String { request.scope.isEmpty ? "chats:read" : request.scope.joined(separator: ", ") }

    private func fact(_ symbol: String, _ text: String, tone: Color) -> some View {
        Label {
            Text(verbatim: text).fixedSize(horizontal: false, vertical: true)
        } icon: {
            Image(systemName: symbol).frame(width: 18)
        }
        .font(.btCallout).foregroundStyle(tone)
    }
}

/// Every project, or the ones ticked, and health-data redaction: the same
/// choice on the consent sheet and when changing a grant later.
struct RemoteProjectsPicker: View {
    @Environment(AppModel.self) private var model
    @Binding var choice: RemoteConsentChoice
    let name: String

    var body: some View {
        VStack(alignment: .leading, spacing: Space.sm) {
            Text("Projects \(name) may read").fontWeight(.medium)
            Picker("", selection: $choice.allProjects) {
                Text("Only the projects I pick").tag(false)
                Text("All projects, including ones added later").tag(true)
            }
            .pickerStyle(.radioGroup).labelsHidden()
            if !choice.allProjects {
                // Up to six fit as they are; more scroll.
                if projects.count <= 6 {
                    projectList
                } else {
                    ScrollView { projectList }.frame(height: 160)
                }
            }
            Text("Chats outside any project are readable only with all projects.")
                .font(.btCallout).foregroundStyle(Color.btTextTertiary)
            Toggle(isOn: $choice.hidesHealthData) {
                Text("Hide health data")
                Text("Best effort: CPF and CNS numbers, birth dates, record numbers and patient names.")
            }
            .toggleStyle(.checkbox)
        }
    }

    private var projectList: some View {
        VStack(alignment: .leading, spacing: Space.xs) {
            ForEach(projects) { project in
                Toggle(isOn: Binding(
                    get: { choice.selected.contains(project.id) },
                    set: { on in if on { choice.selected.insert(project.id) } else { choice.selected.remove(project.id) } })) {
                    Text(verbatim: project.name)
                }
                .toggleStyle(.checkbox)
            }
            if projects.isEmpty {
                Text("No projects yet.").foregroundStyle(Color.btTextTertiary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.leading, Space.lg)
    }

    /// Open projects, plus any archived one this grant already reads.
    private var projects: [Project] {
        model.projects.filter { $0.archivedAt == nil || choice.selected.contains($0.id) }
    }
}

/// "Change…" on a grant: its projects and health-data redaction.
struct RemoteGrantEditor: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let grant: RemoteGrant
    @State private var choice: RemoteConsentChoice

    init(grant: RemoteGrant) {
        self.grant = grant
        _choice = State(initialValue: RemoteConsentChoice(grant))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Space.lg) {
            Text("What \(grant.clientName) may read").font(BTFont.ui(16, .semibold)).foregroundStyle(Color.btText)
            RemoteProjectsPicker(choice: $choice, name: grant.clientName)
            HStack {
                Text("Takes effect at its next request.").font(.btCallout).foregroundStyle(Color.btTextTertiary)
                Spacer()
                Button("Cancel") { dismiss() }.buttonStyle(.bt(.ghost)).keyboardShortcut(.cancelAction)
                Button("Save") {
                    if let projects = choice.projects {
                        model.remoteAccess.update(grant.id, projects: projects, redactsHealthData: choice.hidesHealthData)
                    }
                    dismiss()
                }
                .buttonStyle(.bt(.primary)).keyboardShortcut(.defaultAction)
                .disabled(choice.projects == nil)
            }
        }
        .padding(Space.xl)
        .frame(width: 440)
    }
}

/// "Connect an assistant": the one-use code to type on the assistant's
/// sign-in page, with its expiry, and a new one on request.
struct ConnectAssistantRow: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let access = model.remoteAccess
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let live = access.code.flatMap { $0.isExpired(at: context.date) ? nil : $0 }
            LabeledContent {
                HStack(spacing: Space.sm) {
                    if let live {
                        Text(verbatim: live.code).font(BTFont.mono(18, .medium)).tracking(2).foregroundStyle(Color.btText)
                            .textSelection(.enabled)
                        Button("Copy") {
                            NSPasteboard.general.clearContents()
                            NSPasteboard.general.setString(live.code, forType: .string)
                        }.buttonStyle(.bt(.secondary, size: .small))
                        Button("New code") { Task { await access.makeCode() } }
                            .buttonStyle(.bt(.ghost, size: .small)).disabled(access.isMakingCode)
                    } else {
                        Button(access.code == nil ? "Connect an assistant" : "New code") { Task { await access.makeCode() } }
                            .buttonStyle(.bt(.secondary, size: .small))
                            .disabled(access.status != .connected || access.isMakingCode)
                    }
                }
            } label: {
                Text("Connect an assistant")
                Text(caption(live: live, now: context.date))
            }
        }
    }

    private func caption(live: RemoteConnectionCode?, now: Date) -> String {
        let access = model.remoteAccess
        if let error = access.codeError { return error }
        if let live {
            return "When the assistant's sign-in page asks, type this code. It works once and expires in \(live.remaining(at: now)). A new code replaces it."
        }
        if access.code != nil { return "That code expired. Make a new one." }
        if access.status != .connected { return "Available once remote access is connected." }
        return "Makes a code to type on the assistant's sign-in page. This Mac then asks you to allow it."
    }
}
