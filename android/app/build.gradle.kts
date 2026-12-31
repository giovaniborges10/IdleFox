plugins {
    id("com.android.application")
}

android {
    namespace = "app.idlefox.android"
    compileSdk = 37
    defaultConfig {
        applicationId = "app.idlefox.android"
        minSdk = 29
        targetSdk = 36
        versionCode = 5
        versionName = "0.3.0"
    }
}

dependencies {
    implementation("androidx.webkit:webkit:1.18.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20261213") // no celular, vem com o Android
}

// O controle de ritmo é o mesmo arquivo da versão Windows.
abstract class CopyPace : DefaultTask() {
    @get:InputFile
    abstract val source: RegularFileProperty

    @get:OutputDirectory
    abstract val output: DirectoryProperty

    @TaskAction
    fun copy() {
        source.get().asFile.copyTo(output.get().file("game-preload.js").asFile, overwrite = true)
    }
}

val copyPace = tasks.register<CopyPace>("copyPace") {
    source = rootProject.layout.projectDirectory.file("../game-preload.js")
}
androidComponents.onVariants { variant ->
    variant.sources.assets?.addGeneratedSourceDirectory(copyPace, CopyPace::output)
}
