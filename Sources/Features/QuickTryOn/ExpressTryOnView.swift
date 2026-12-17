import OSLog
import PhotosUI
import SwiftUI
import UIKit

// MARK: - ExpressTryOn — photograph a jewel, see it on your own photo
//
// The four-step QuickTryOn wizard only tries pieces that already live in the
// catalogue or the wardrobe. This screen is the shortcut for a piece seen in a
// shop window or a magazine: one photo of the jewel, one photo of yourself,
// one tap. The self photo is kept on the device, so the next try only needs a
// new jewel photo.

// MARK: - Jewel kind

/// Where the piece is worn. `.auto` lets the model read it from the photo;
/// the other cases remove the ambiguity (a chain can be a necklace or a bracelet).
enum ExpressJewelKind: String, CaseIterable, Identifiable {
    case auto, ring, necklace, earrings, bracelet, watch

    var id: String { rawValue }

    var label: String {
        switch self {
        case .auto:     return L10n.ExpressTryOnUI.kindAuto
        case .ring:     return L10n.ExpressTryOnUI.kindRing
        case .necklace: return L10n.ExpressTryOnUI.kindNecklace
        case .earrings: return L10n.ExpressTryOnUI.kindEarrings
        case .bracelet: return L10n.ExpressTryOnUI.kindBracelet
        case .watch:    return L10n.ExpressTryOnUI.kindWatch
        }
    }

    /// Prompt fragment, in English like every other generation prompt.
    private var placement: String {
        switch self {
        case .auto:     return "worn where such a piece is naturally worn"
        case .ring:     return "a ring, worn on a finger"
        case .necklace: return "a necklace, worn around the neck"
        case .earrings: return "earrings, worn on the ears"
        case .bracelet: return "a bracelet, worn on the wrist"
        case .watch:    return "a watch, worn on the wrist"
        }
    }

    var prompt: String {
        """
        EDIT the reference photo of the person: keep the SAME background, lighting, colours and mood — \
        only add the jewelry piece shown in the second image (\(placement)), rendered at realistic \
        true-to-life scale (never oversized). Photorealistic, seamlessly composited. \
        Do NOT beautify, relight, recolour or replace the background. \
        Keep the person's face, skin tone, and pose exactly the same.
        """
    }
}

// MARK: - Self photo store

/// Last photo of the user, kept on the device only, so that a second try needs
/// nothing but a new jewel photo. Deleted by "Changer ma photo".
enum ExpressSelfPhotoStore {
    private static let fileURL: URL = {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return base
            .appendingPathComponent("ExpressTryOn", isDirectory: true)
            .appendingPathComponent("self.jpg")
    }()

    static func load() async -> UIImage? {
        let url = fileURL
        return await Task.detached(priority: .userInitiated) {
            guard let data = try? Data(contentsOf: url) else { return nil }
            return UIImage(data: data)
        }.value
    }

    static func save(_ image: UIImage) {
        let url = fileURL
        Task.detached(priority: .utility) {
            guard let data = image.jpegData(compressionQuality: 0.9) else { return }
            try? FileManager.default.createDirectory(
                at: url.deletingLastPathComponent(),
                withIntermediateDirectories: true
            )
            try? data.write(to: url, options: [.atomic, .completeFileProtection])
        }
    }

    static func delete() {
        try? FileManager.default.removeItem(at: fileURL)
    }
}

// MARK: - View model

@Observable
@MainActor
final class ExpressTryOnViewModel {

    enum Slot: String, Identifiable {
        case jewel, person
        var id: String { rawValue }
    }

    var jewelPhoto: UIImage?
    var selfPhoto: UIImage?
    var kind: ExpressJewelKind = .auto
    var result: UIImage?
    var isGenerating = false
    var errorMessage: String?

    private let log = Logger(subsystem: "com.ecrin.jewelry", category: "express-tryon")

    var canGenerate: Bool {
        jewelPhoto != nil && selfPhoto != nil && !isGenerating
    }

    func restoreSelfPhoto() async {
        guard selfPhoto == nil else { return }
        selfPhoto = await ExpressSelfPhotoStore.load()
    }

    func set(_ image: UIImage, for slot: Slot) {
        // Bounded size and upright pixels: a 48 MP capture costs ~120 MB once
        // decoded, and 2048 px is all the generation uses.
        let prepared = Self.normalized(image, maxDimension: 2048)
        errorMessage = nil
        switch slot {
        case .jewel:
            jewelPhoto = prepared
        case .person:
            selfPhoto = prepared
            ExpressSelfPhotoStore.save(prepared)
        }
    }

    func load(_ item: PhotosPickerItem, for slot: Slot) async {
        guard let data = try? await item.loadTransferable(type: Data.self),
              let image = DownsampledImageLoader.downsample(data: data, maxPixelSize: 2048)
                ?? UIImage(data: data)
        else {
            errorMessage = ImageGenerationService.GenerationError.invalidImage.localizedDescription
            return
        }
        set(image, for: slot)
    }

    func forgetSelfPhoto() {
        selfPhoto = nil
        ExpressSelfPhotoStore.delete()
    }

    /// Keeps the self photo: the next try only needs a new jewel.
    func nextJewel() {
        jewelPhoto = nil
        result = nil
        errorMessage = nil
    }

    func generate(showPaywall: () -> Void) async {
        guard !isGenerating, let jewelPhoto, let selfPhoto else { return }
        guard CreditsManager.shared.consume(count: 1, showPaywall: showPaywall) else { return }

        isGenerating = true
        errorMessage = nil
        defer { isGenerating = false }

        let service = ImageGenerationService.shared
        do {
            guard let reference = await service.photographedReferenceData(jewelPhoto) else {
                throw ImageGenerationService.GenerationError.invalidImage
            }
            result = try await service.tryOnQuick(
                photo: selfPhoto,
                prompt: kind.prompt,
                category: .jewelry,
                referenceImageData: reference
            )
            CreditsManager.shared.syncDetached()
            GamingService.shared.record(.tryOnGenerated)
        } catch let error as ImageGenerationService.GenerationError {
            CreditsManager.shared.refund(count: 1)
            switch error {
            case .quotaExceeded:
                if !CreditsManager.shared.isUnlimited {
                    CreditsManager.shared.remaining = 0
                    showPaywall()
                }
            default:
                errorMessage = error.localizedDescription
            }
        } catch {
            CreditsManager.shared.refund(count: 1)
            log.error("Express try-on failed: \(error.localizedDescription, privacy: .public)")
            errorMessage = L10n.QuickTryOnUI.generationFailedRetry
        }
    }

    private static func normalized(_ image: UIImage, maxDimension: CGFloat) -> UIImage {
        let size = image.size
        let longest = max(size.width, size.height)
        guard longest > 0 else { return image }
        let ratio = min(1, maxDimension / longest)
        let target = CGSize(width: (size.width * ratio).rounded(), height: (size.height * ratio).rounded())
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1
        return UIGraphicsImageRenderer(size: target, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: target))
        }
    }
}

// MARK: - View

struct ExpressTryOnView: View {
    @Environment(AppState.self) private var appState
    @Environment(\.dismiss) private var dismiss

    @State private var vm = ExpressTryOnViewModel()

    @State private var cameraSlot: ExpressTryOnViewModel.Slot?
    @State private var librarySlot: ExpressTryOnViewModel.Slot = .jewel
    @State private var showLibrary = false
    @State private var libraryItem: PhotosPickerItem?
    @State private var cameraDenied = false
    @State private var showResult = false
    @State private var showPaywall = false
    @State private var showGenerationAuth = false

    var body: some View {
        ZStack {
            EcrinColor.background.ignoresSafeArea()

            VStack(spacing: 0) {
                header
                    .padding(.horizontal, EcrinSpacing.lg)
                    .padding(.top, EcrinSpacing.md)

                ScrollView(showsIndicators: false) {
                    VStack(spacing: EcrinSpacing.lg) {
                        HStack(spacing: EcrinSpacing.md) {
                            slotTile(.jewel, title: L10n.ExpressTryOnUI.jewelSlot,
                                     icon: "sparkles", image: vm.jewelPhoto)
                            slotTile(.person, title: L10n.ExpressTryOnUI.selfSlot,
                                     icon: "person.crop.circle", image: vm.selfPhoto)
                        }
                        .frame(height: 260)

                        if vm.selfPhoto != nil {
                            Button(L10n.ExpressTryOnUI.changeMyPhoto) { vm.forgetSelfPhoto() }
                                .font(EcrinFont.caption)
                                .foregroundStyle(EcrinColor.textSecondary)
                                .buttonStyle(.plain)
                        }

                        kindPicker

                        GlassCard(cornerRadius: 14) {
                            HStack(alignment: .top, spacing: EcrinSpacing.md) {
                                Image(systemName: "lightbulb.fill")
                                    .font(.system(size: 13))
                                    .foregroundStyle(EcrinColor.gold)
                                VStack(alignment: .leading, spacing: EcrinSpacing.xs) {
                                    Text(L10n.ExpressTryOnUI.tip)
                                    Text(L10n.ExpressTryOnUI.selfPhotoKept)
                                }
                                .font(EcrinFont.caption)
                                .foregroundStyle(EcrinColor.textSecondary)
                                .fixedSize(horizontal: false, vertical: true)
                                Spacer(minLength: 0)
                            }
                            .padding(EcrinSpacing.md)
                        }

                        if let message = vm.errorMessage {
                            Text(message)
                                .font(EcrinFont.caption)
                                .foregroundStyle(.red)
                                .multilineTextAlignment(.center)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .padding(.horizontal, EcrinSpacing.lg)
                    .padding(.vertical, EcrinSpacing.md)
                }

                generateBar
                    .padding(.horizontal, EcrinSpacing.lg)
                    .padding(.vertical, EcrinSpacing.md)
                    .background {
                        Rectangle()
                            .fill(EcrinColor.surface)
                            .ignoresSafeArea(edges: .bottom)
                    }
            }
        }
        .preferredColorScheme(.dark)
        .task { await vm.restoreSelfPhoto() }
        .photosPicker(isPresented: $showLibrary, selection: $libraryItem, matching: .images)
        .onChange(of: libraryItem) { _, item in
            guard let item else { return }
            let slot = librarySlot
            libraryItem = nil
            Task { await vm.load(item, for: slot) }
        }
        .fullScreenCover(item: $cameraSlot) { slot in
            CameraCapture(
                onCapture: { image in
                    vm.set(image, for: slot)
                    cameraSlot = nil
                },
                onCancel: { cameraSlot = nil },
                // Rear camera for the jewel in front of you, front camera for yourself.
                device: slot == .jewel ? .rear : .front
            )
            .ignoresSafeArea()
        }
        .alert(L10n.ExpressTryOnUI.cameraDeniedTitle, isPresented: $cameraDenied) {
            Button(L10n.TryOnUI.openSettings) {
                if let url = URL(string: UIApplication.openSettingsURLString) {
                    UIApplication.shared.open(url)
                }
            }
            Button(L10n.Common.cancel, role: .cancel) {}
        } message: {
            Text(L10n.TryOnUI.cameraAccessSettingsHint)
        }
        .sheet(isPresented: $showPaywall) {
            EmotionalPaywallView(generatedImages: SessionCreationsStore.images)
        }
        .sheet(isPresented: $showGenerationAuth) {
            GenerationSignInSheet {
                Task { await vm.generate(showPaywall: { showPaywall = true }) }
            }
            .environment(appState)
        }
        .fullScreenCover(isPresented: $showResult) {
            if let image = vm.result {
                QuickTryOnResultView(
                    image: image,
                    modeName: L10n.ExpressTryOnUI.title,
                    onRetry: {
                        showResult = false
                        vm.result = nil
                    },
                    onClose: {
                        showResult = false
                        dismiss()
                    },
                    onNextJewelry: canTryAnother ? {
                        showResult = false
                        vm.nextJewel()
                    } : nil,
                    creditsRemaining: CreditsManager.shared.remaining,
                    beforeImage: vm.selfPhoto
                )
                .environment(appState)
            }
        }
        .onChange(of: vm.result) { _, newResult in
            if let image = newResult {
                SessionCreationsStore.add(image)
                showResult = true
            }
        }
        .accessibilityIdentifier("expresstryon.root")
    }

    private var canTryAnother: Bool {
        CreditsManager.shared.isUnlimited || CreditsManager.shared.remaining > 0
    }

    // MARK: Header

    private var header: some View {
        HStack(spacing: EcrinSpacing.md) {
            Button { dismiss() } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 14, weight: .medium))
                    .foregroundStyle(EcrinColor.textSecondary)
                    .padding(10)
                    .background(EcrinColor.glassFill, in: Circle())
                    .overlay(Circle().strokeBorder(EcrinColor.glassStroke, lineWidth: 0.5))
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L10n.Common.close)

            Spacer()

            VStack(spacing: 2) {
                Text(L10n.ExpressTryOnUI.title)
                    .font(EcrinFont.label)
                    .kerning(3)
                    .foregroundStyle(EcrinColor.gold)
                Text(L10n.ExpressTryOnUI.subtitle)
                    .font(EcrinFont.caption)
                    .foregroundStyle(EcrinColor.textSecondary)
                    .multilineTextAlignment(.center)
            }

            Spacer()

            // Balances the close button so the title stays centred.
            Color.clear.frame(width: 44, height: 44)
        }
    }

    // MARK: Photo slots

    private func slotTile(
        _ slot: ExpressTryOnViewModel.Slot,
        title: String,
        icon: String,
        image: UIImage?
    ) -> some View {
        Menu {
            if CameraAvailability.isAvailable {
                Button {
                    openCamera(for: slot)
                } label: {
                    Label(L10n.ExpressTryOnUI.takePhoto, systemImage: "camera")
                }
            }
            Button {
                librarySlot = slot
                showLibrary = true
            } label: {
                Label(L10n.ExpressTryOnUI.chooseFromLibrary, systemImage: "photo.on.rectangle")
            }
        } label: {
            ZStack {
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                    .fill(EcrinColor.glassFill)

                if let image {
                    Color.black
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFit()
                } else {
                    VStack(spacing: EcrinSpacing.sm) {
                        Image(systemName: icon)
                            .font(.system(size: 34, weight: .thin))
                            .foregroundStyle(EcrinColor.gold)
                        Text(title)
                            .font(EcrinFont.cardTitle)
                            .foregroundStyle(EcrinColor.textPrimary)
                        Text(L10n.ExpressTryOnUI.slotHint)
                            .font(EcrinFont.caption)
                            .foregroundStyle(EcrinColor.textMuted)
                            .multilineTextAlignment(.center)
                    }
                    .padding(EcrinSpacing.sm)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                    .strokeBorder(
                        image != nil ? EcrinColor.gold.opacity(0.4) : EcrinColor.glassStroke,
                        style: StrokeStyle(lineWidth: 1, dash: image != nil ? [] : [6])
                    )
            }
            .contentShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
        }
        .accessibilityLabel(title)
        .accessibilityIdentifier("expresstryon.slot.\(slot.rawValue)")
    }

    private func openCamera(for slot: ExpressTryOnViewModel.Slot) {
        Task {
            if await CameraAvailability.requestPermission() {
                cameraSlot = slot
            } else {
                cameraDenied = true
            }
        }
    }

    // MARK: Kind picker

    private var kindPicker: some View {
        VStack(alignment: .leading, spacing: EcrinSpacing.sm) {
            Text(L10n.ExpressTryOnUI.kindHeader)
                .font(EcrinFont.label)
                .kerning(2)
                .textCase(.uppercase)
                .foregroundStyle(EcrinColor.textMuted)

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: EcrinSpacing.sm) {
                    ForEach(ExpressJewelKind.allCases) { kind in
                        let selected = vm.kind == kind
                        Button {
                            vm.kind = kind
                        } label: {
                            Text(kind.label)
                                .font(EcrinFont.caption)
                                .foregroundStyle(selected ? EcrinColor.background : EcrinColor.gold)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 8)
                                .background(
                                    selected ? EcrinColor.gold : EcrinColor.gold.opacity(0.08),
                                    in: Capsule()
                                )
                                .overlay(Capsule().strokeBorder(EcrinColor.gold.opacity(0.3), lineWidth: 0.5))
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(selected ? .isSelected : [])
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: Generate

    private var generateBar: some View {
        Button {
            Task { await generateWithAuth() }
        } label: {
            HStack(spacing: EcrinSpacing.sm) {
                if vm.isGenerating {
                    ProgressView().tint(EcrinColor.background)
                    Text(L10n.QuickTryOnUI.creationInProgress)
                } else {
                    Image(systemName: "sparkle")
                        .font(.system(size: 13))
                    Text(L10n.ExpressTryOnUI.tryCta)
                    Text(verbatim: "· \(L10n.ExpressTryOnUI.creditCost)")
                        .opacity(0.7)
                }
            }
            .font(EcrinFont.cta)
            .kerning(2)
            .textCase(.uppercase)
            .foregroundStyle(vm.canGenerate || vm.isGenerating ? EcrinColor.background : EcrinColor.textMuted)
            .frame(maxWidth: .infinity)
            .padding(.vertical, EcrinSpacing.md)
            .background(
                vm.canGenerate || vm.isGenerating ? EcrinColor.gold : EcrinColor.gold.opacity(0.25),
                in: Capsule()
            )
        }
        .buttonStyle(.plain)
        .disabled(!vm.canGenerate)
        .accessibilityIdentifier("expresstryon.generate")
    }

    private func generateWithAuth() async {
        if await GenerationAuthGate.ensureSession() {
            await vm.generate(showPaywall: { showPaywall = true })
        } else {
            showGenerationAuth = true
        }
    }
}
