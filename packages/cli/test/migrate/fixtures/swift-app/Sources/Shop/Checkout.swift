import Foundation

final class CheckoutModel {
    func open(cartSize: Int) {
        Telemetry.shared.logEvent("Checkout Opened", parameters: ["items": cartSize, "express": false])
        // Telemetry.shared.logEvent("Commented Out")
        let label = "Telemetry.shared.logEvent(\"In A String\")"
        print(label)
    }

    func paid(total: Double) {
        Telemetry.shared.logEvent("Order Paid", parameters: ["total": 12.5, "currency": "points"])
        Telemetry.shared.setUserId(account.id)
        Telemetry.shared.screen("Receipt")
    }
}
