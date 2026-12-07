plugins {
    id("com.android.application") version "8.5.2"
    id("org.jetbrains.kotlin.android") version "1.9.24"
}
val qaSourceSha = providers.gradleProperty("qaSourceSha").get()
require(qaSourceSha.matches(Regex("[a-f0-9]{40}"))) { "Exact source SHA required" }
val copied = layout.buildDirectory.dir("generated/qa707-source")
val copyPrintSource by tasks.registering(Sync::class) {
    from("../app/src/main/java") {
        include("com/cpipos/pos/NativePrintTransport.kt", "com/cpipos/pos/HtmlReceiptRasterizer.kt", "com/cpipos/pos/ThermalCompatibility.kt", "android/print/CpiposPrintDocumentAdapterCallbacks.java")
    }
    into(copied)
}
android {
    namespace = "com.cpipos.pos"
    compileSdk = 34
    defaultConfig {
        applicationId = "com.cpipos.pos.printqa707"
        minSdk = 26
        targetSdk = 34
        versionCode = 41
        // Preserve exact 1.0.32 finishing selector; this is a distinct offline app, not an upgrade.
        versionName = "1.0.32"
        buildConfigField("String", "CPIPOS_API_BASE_URL", "\"https://offline.invalid\"")
        buildConfigField("String", "QA_SOURCE_SHA", "\"$qaSourceSha\"")
    }
    sourceSets.getByName("main").java.srcDir(copied)
    buildFeatures { buildConfig = true }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
}
tasks.named("preBuild").configure { dependsOn(copyPrintSource) }
androidComponents { beforeVariants(selector().withBuildType("release")) { it.enable = false } }
dependencies { implementation("androidx.core:core-ktx:1.13.1") }
