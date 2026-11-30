import Foundation
import Synchronization
import Testing
@testable import AbstractCore

/// ABS-220: connection codes, the consent decision and grant edits, on this
/// Mac's side. Made-up clients and ids only.
@Suite struct RemoteConsentTests {
    typealias G = GatewayAccessTests

    static func request(id: String = "r1", in seconds: TimeInterval = 60, loopback: Bool = false) -> RemoteConsentRequest {
        RemoteConsentRequest(id: id, clientName: "Test Assistant", clientDomain: nil, redirectHost: "assistant.example",
                             loopback: loopback, scope: ["chats:read"], expiresAt: Date().addingTimeInterval(seconds))
    }

    static func consentFrame(id: String, in seconds: TimeInterval) -> String {
        let ms = Int((Date().timeIntervalSince1970 + seconds) * 1000)
        return #"{"v":1,"type":"consent_request","id":"\#(id)","expiresAt":\#(ms),"scope":["chats:read"],"client":{"name":"Test Assistant","redirectHost":"assistant.example","loopback":false}}"#
    }

    // MARK: The choice on the sheet

    @Test func nothingIsAllowedUntilAProjectIsChosen() {
        var choice = RemoteConsentChoice()
        #expect(choice.projects == nil && choice.grant(for: Self.request()) == nil)
        #expect(choice.hidesHealthData)
        choice.selected = ["p1"]
        let grant = choice.grant(for: Self.request())
        #expect(grant?.projects == .only(["p1"]) && grant?.redactsHealthData == true && grant?.clientName == "Test Assistant")
        #expect(grant.map { GatewayProtocol.validGrant($0.id) != nil } == true)
        choice.allProjects = true
        #expect(choice.projects == .all)
        #expect(RemoteConsentChoice(grant!) == RemoteConsentChoice(selected: ["p1"], hidesHealthData: true))
    }

    @Test func aCodeCountsDownAndExpires() {
        let now = Date(timeIntervalSince1970: 1_000)
        let code = RemoteConnectionCode(code: "ABCD-EFGH", expiresAt: now.addingTimeInterval(581))
        #expect(code.remaining(at: now) == "9:41" && !code.isExpired(at: now))
        #expect(code.remaining(at: now.addingTimeInterval(581)) == "0:00" && code.isExpired(at: now.addingTimeInterval(581)))
        #expect(code.remaining(at: now.addingTimeInterval(900)) == "0:00")
    }

    // MARK: Deciding

    @Test func theDeadlineCancelsTheSheetAndDenies() async {
        let cancelled = Mutex(false)
        // No wall-clock check on when it answered: a starved CI runner can stretch a
        // 1.5 s sleep past 10 s. The deadline's effect, cancel and deny, is what's checked.
        let grant = await RemoteAccessClient.decide(Self.request(in: 2.5), { _ in
            // A sheet nobody answers: it waits until it's told to close.
            await withTaskCancellationHandler {
                try? await Task.sleep(for: .seconds(3600))
                return RemoteGrant(clientName: "late", projects: .all)
            } onCancel: { cancelled.withLock { $0 = true } }
        })
        #expect(grant == nil && cancelled.withLock { $0 })
    }

    @Test func aSheetThatIgnoresCancellationCantHoldTheAnswerBack() async {
        let gate = AsyncStream<Void>.makeStream()
        let grant = await RemoteAccessClient.decide(Self.request(in: 1.2), { _ in
            for await _ in gate.stream {}
            return RemoteGrant(clientName: "late", projects: .all)
        })
        gate.continuation.finish()
        #expect(grant == nil)
    }

    @Test func anAnswerBeforeTheDeadlineIsTheAnswer() async {
        let allowed = await RemoteAccessClient.decide(Self.request(), { _ in RemoteGrant(clientName: "x", projects: .only(["p1"])) })
        #expect(allowed?.projects == .only(["p1"]))
        let denied = await RemoteAccessClient.decide(Self.request(), { _ in nil })
        #expect(denied == nil)
    }

    @Test func aTimedOutRequestIsDeniedAndRecordsNothing() async throws {
        let fixture = try ChatFeedTests.Fixture()
        let socket = G.FakeSocket()
        let h = try G.harness(G.FakeSockets([socket]), fixture: fixture, consent: { _ in
            try? await Task.sleep(for: .seconds(3600))
            return RemoteGrant(clientName: "late", projects: .all)
        })
        await h.client.start()
        socket.deliver(G.hello())
        socket.deliver(Self.consentFrame(id: "slow", in: 1.3))
        try await G.until { socket.frames("consent_response").count == 1 }
        #expect(socket.frames("consent_response").first?["approve"] == .bool(false))
        #expect(h.grants.load().isEmpty)
        await h.client.stop()
    }

    @Test func denyingSendsNoAndRecordsNothing() async throws {
        let fixture = try ChatFeedTests.Fixture()
        let socket = G.FakeSocket()
        let h = try G.harness(G.FakeSockets([socket]), fixture: fixture, consent: { _ in nil })
        await h.client.start()
        socket.deliver(G.hello())
        socket.deliver(Self.consentFrame(id: "no", in: 60))
        try await G.until { socket.frames("consent_response").count == 1 }
        let frame = socket.frames("consent_response")[0]
        #expect(frame["approve"] == .bool(false) && frame["grantId"] == nil && frame["projects"] == nil)
        #expect(h.grants.load().isEmpty)
        await h.client.stop()
    }

    // MARK: Codes

    @Test func aCodeNeedsAConnectionAndAnAnswer() async throws {
        let fixture = try ChatFeedTests.Fixture()
        let socket = G.FakeSocket()
        let h = try G.harness(G.FakeSockets([socket]), fixture: fixture)
        await #expect(throws: RemoteAccessError.notConnected) { try await h.client.connectionCode() }
        await h.client.start()
        socket.deliver(G.hello())
        try await G.until { await h.client.isConnected }
        // The gateway never answers: the harness's short sleeps pass at once.
        await #expect(throws: RemoteAccessError.timedOut) { try await h.client.connectionCode(timeout: 10) }
        await h.client.stop()
    }

    // MARK: Project edits

    @Test func editsReachTheGatewayAtOnceAndAfterReconnecting() async throws {
        let fixture = try ChatFeedTests.Fixture()
        let first = G.FakeSocket(), second = G.FakeSocket()
        let sockets = G.FakeSockets([first, second])
        let h = try G.harness(sockets, grants: [RemoteGrant(id: G.grantId, clientName: "Test Assistant", projects: .only(["p1"]))],
                              fixture: fixture)
        await h.client.start()
        // The gateway agrees: nothing to send.
        first.deliver(#"{"v":1,"type":"hello","macId":"m","grants":[{"id":"\#(G.grantId)","projects":["p1"],"phi":false,"createdAt":1}]}"#)
        try await G.until { await h.client.isConnected }
        await h.client.update(RemoteGrant(id: G.grantId, clientName: "x", projects: .only(["p2"]), redactsHealthData: true))
        try await G.until { first.frames("grant_update").count == 1 }
        #expect(first.frames("grant_update")[0]["projects"] == .array([.string("p2")]))
        #expect(first.frames("grant_update")[0]["phi"] == .bool(true))

        // Dropped before the gateway stored it: the next hello still has p1, so it's sent again.
        first.drop()
        try await G.until { sockets.made.withLock { $0.count } == 2 }
        second.deliver(#"{"v":1,"type":"hello","macId":"m","grants":[{"id":"\#(G.grantId)","projects":["p1"],"phi":false,"createdAt":1}]}"#)
        try await G.until { second.frames("grant_update").count == 1 }
        let resent = second.frames("grant_update")[0]
        #expect(resent["grantId"]?.string == G.grantId && resent["projects"] == .array([.string("p2")]) && resent["phi"] == .bool(true))
        #expect(second.frames("revoke").isEmpty)
        await h.client.stop()
    }

    @Test func helloCarriesTheGatewaysCopyOfEachGrant() {
        let hello = GatewayProtocol.parse(#"{"v":1,"type":"hello","macId":"m","grants":[{"id":"\#(G.grantId)","projects":"*","phi":true,"createdAt":1}]}"#)
        #expect(hello == .hello(macId: "m", grants: [GatewayGrant(id: G.grantId, projects: .all, phi: true)]))
    }
}
