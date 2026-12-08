import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.library") version "8.13.2"
    id("org.jetbrains.kotlin.android") version "2.3.20"
}

val extraSources: String? = providers.gradleProperty("ayumiExtraSources").orNull

android {
    namespace = "ayumi"
    compileSdk = 36

    defaultConfig {
        minSdk = 23
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    testOptions {
        unitTests.all { test ->
            test.systemProperty("ayumi.conformance", layout.projectDirectory.dir("../conformance").asFile.absolutePath)
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
        allWarningsAsErrors.set(true)
    }
    sourceSets.named("main") {
        kotlin.setSrcDirs(listOfNotNull(projectDir, extraSources?.let { file(it) }))
        kotlin.include("*.kt")
    }
    sourceSets.named("test") {
        kotlin.setSrcDirs(listOf("src/test/kotlin"))
    }
}

dependencies {
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.16")
}
