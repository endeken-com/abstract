import Foundation

/// The code "Connect an assistant" shows (ABS-220): `XXXX-XXXX`, typed on the
/// gateway's authorize page to pick this Mac. Valid 10 minutes and usable
/// once; making a new one voids the previous one.
public struct RemoteConnectionCode: Sendable, Hashable {
    public var code: String
    public var expiresAt: Date

    public init(code: String, expiresAt: Date) {
        self.code = code
        self.expiresAt = expiresAt
    }

    public func isExpired(at now: Date = Date()) -> Bool { now >= expiresAt }

    /// "9:41" until it expires, for the panel's countdown.
    public func remaining(at now: Date = Date()) -> String {
        let seconds = max(0, Int(expiresAt.timeIntervalSince(now).rounded(.up)))
        return String(format: "%d:%02d", seconds / 60, seconds % 60)
    }
}

/// What the person picks on the consent sheet (ABS-220): every project, or
/// some of them, and whether health data is hidden from this assistant.
public struct RemoteConsentChoice: Sendable, Hashable {
    public var allProjects: Bool
    public var selected: Set<String>
    public var hidesHealthData: Bool

    /// Nothing is chosen at first, and health data starts hidden: allowing
    /// more is always a deliberate click.
    public init(allProjects: Bool = false, selected: Set<String> = [], hidesHealthData: Bool = true) {
        self.allProjects = allProjects
        self.selected = selected
        self.hidesHealthData = hidesHealthData
    }

    /// A grant's current settings, for editing it.
    public init(_ grant: RemoteGrant) {
        switch grant.projects {
        case .all: self.init(allProjects: true, hidesHealthData: grant.redactsHealthData)
        case .only(let ids): self.init(selected: ids, hidesHealthData: grant.redactsHealthData)
        }
    }

    /// nil until at least one project, or all of them, is chosen.
    public var projects: RemoteProjects? {
        if allProjects { return .all }
        return selected.isEmpty ? nil : .only(selected)
    }

    /// The grant Allow records, with a fresh id this Mac makes.
    public func grant(for request: RemoteConsentRequest, now: Date = Date()) -> RemoteGrant? {
        projects.map {
            RemoteGrant(clientName: request.clientName, clientDomain: request.clientDomain, projects: $0,
                        redactsHealthData: hidesHealthData, createdAt: now)
        }
    }
}
